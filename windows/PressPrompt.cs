using System.Diagnostics;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Luma;

// The PRESSCARD of the hub: GET /v1/host/card/<handoff ID or job ID>.
sealed record PressLine(string Label, string Text);
sealed record PressCard(string Handoff, string Digest, string Title, string? Label, PressLine[] Lines,
    string[] Files, string? Yes = null, string? Approve = null);

interface IPressHub {
    bool Ready { get; }
    Task<PressCard> Card(string handoff);
    void Press(PressCard card, bool approve);
}

/// The hub that this app started with a start pipe: the card comes from its native route, and a press is one line
/// into its standard input. No key, token or header is a proof of the owner. The line on that pipe is.
sealed class PressDoor(HttpClient host, string bearer, Stream start, Func<bool> ready) : IPressHub {
    public bool Ready => ready();

    /// host has the address of /v1/host/ as its base, and bearer is '<token>.<permissionsProof>'. No Origin is sent.
    public async Task<PressCard> Card(string handoff) {
        using var request = new HttpRequestMessage(HttpMethod.Get, "card/" + handoff);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        using var reply = await host.SendAsync(request);
        reply.EnsureSuccessStatusCode();
        return await reply.Content.ReadFromJsonAsync<PressCard>(JsonSerializerOptions.Web) ?? throw new IOException();
    }

    public void Press(PressCard card, bool approve) {
        if (!Ready) throw new IOException();
        byte[] line = PressPrompt.Line(card, approve);
        lock (start) {
            start.Write(line);
            start.Flush();
        }
    }
}

/// Shows the card of a press in a window of this app, asks Windows for the owner and hands the answer to the hub.
/// It is used on the thread of the window.
sealed class PressPrompt {
    public enum Outcome { Sent, Cancelled, Interrupted, Busy, Unavailable }
    public enum Choice { Approve, Decline, Cancel }

    static readonly Regex Id = new("^(hand|press)_[A-Za-z0-9_-]{8,64}$", RegexOptions.CultureInvariant);
    readonly IPressHub hub;
    bool running;

    // Only test sources set these five.
    public Func<PressCard, Task<Choice>> Ask;
    /// Each call asks Windows anew: no earlier proof counts for this one.
    public Func<string, CancellationToken, Task<bool>> Authenticate;
    public TimeSpan Limit = TimeSpan.FromSeconds(120);
    /// Calls back once the session is locked, switched or put to sleep, until disposed.
    public Func<Action, IDisposable> Watch;
    public Action<Uri> Browse = address =>
        Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true })?.Dispose();

    /// window answers the handle of the app's window, or zero where there is none.
    public PressPrompt(IPressHub hub, Func<nint> window) {
        this.hub = hub;
#if WINDOWS
        Ask = card => Task.FromResult(PressWindow.Ask(window(), card));
        Watch = seen => new Away(seen);
#else
        Ask = _ => Task.FromResult(Choice.Cancel);
        Watch = _ => new Nothing();
#endif
        Authenticate = async (reason, token) => {
            nint owner = window();
            return OperatingSystem.IsWindows() && owner != 0 && await Presence.Prove(owner, reason, token);
        };
    }

    /// The LINE of the press door: exactly these five fields and a line feed.
    public static byte[] Line(PressCard card, bool approve) => Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new {
        type = "press", handoff = card.Handoff, digest = card.Digest, decision = approve ? "approve" : "decline",
        shown = card.Files
    }) + "\n");

    async Task<PressCard?> Card(string handoff) {
        if (!Id.IsMatch(handoff)) return null;
        try {
            var card = await hub.Card(handoff);
            return card is { Digest: not null, Title: not null, Lines: not null, Files: not null } &&
                card.Handoff == handoff && card.Lines.All(line => line is { Label: not null, Text: not null })
                ? card : null;
        } catch (Exception) {
            return null;
        }
    }

    public async Task<Outcome> Open(string handoff) {
        // One prompt at a time.
        if (running) return Outcome.Busy;
        running = true;
        try {
            if (await Card(handoff) is not { } card) return Outcome.Unavailable;
            var interrupted = new TaskCompletionSource();
            using var watch = Watch(() => interrupted.TrySetResult());

            var choice = await Ask(card);
            if (choice == Choice.Cancel) return Outcome.Cancelled;
            // After an interruption nothing can be sent, so Windows is not asked.
            if (interrupted.Task.IsCompleted) return Outcome.Interrupted;
            string reason = (choice == Choice.Approve ? card.Yes ?? "Approve" : "Decline") + " \"" + card.Title + "\""
                + (card.Label == null ? "" : " for " + card.Label);
            using var stop = new CancellationTokenSource();
            var proof = Authenticate(reason, stop.Token);
            // The answer of Windows, the limit or an interruption, whichever is first. A later answer is dropped.
            var first = await Task.WhenAny(proof, Task.Delay(Limit, stop.Token), interrupted.Task);
            stop.Cancel();
            // A prompt that is closed, refused, failed or too late proves nothing, and nothing is sent.
            bool proven = first == proof && proof.IsCompletedSuccessfully && proof.Result;
            if (interrupted.Task.IsCompleted) return Outcome.Interrupted;
            if (!proven || !hub.Ready) return Outcome.Cancelled;
            try { hub.Press(card, choice == Choice.Approve); } catch (Exception) { return Outcome.Unavailable; }
            return Outcome.Sent;
        } finally {
            running = false;
        }
    }

    /// approve:<ID> of the page: opens the address of a job's card in the browser, and no other address.
    public async Task<Outcome> Approve(string handoff) {
        if (await Card(handoff) is { } card && Uri.TryCreate(card.Approve, UriKind.Absolute, out var address) &&
            address.Scheme == "https" && address.AbsolutePath == "/approve" && address.Fragment.Length > 1) {
            try { Browse(address); } catch (Exception) { return Outcome.Unavailable; }
            return Outcome.Sent;
        }
        return Outcome.Unavailable;
    }

    sealed class Nothing : IDisposable {
        public void Dispose() { }
    }

#if WINDOWS
    sealed class Away : IDisposable {
        readonly Action seen;

        public Away(Action seen) {
            this.seen = seen;
            Microsoft.Win32.SystemEvents.SessionSwitch += Switched;
            Microsoft.Win32.SystemEvents.PowerModeChanged += Powered;
        }

        void Switched(object? sender, Microsoft.Win32.SessionSwitchEventArgs e) => seen();

        void Powered(object? sender, Microsoft.Win32.PowerModeChangedEventArgs e) {
            if (e.Mode == Microsoft.Win32.PowerModes.Suspend) seen();
        }

        public void Dispose() {
            Microsoft.Win32.SystemEvents.SessionSwitch -= Switched;
            Microsoft.Win32.SystemEvents.PowerModeChanged -= Powered;
        }
    }

    /// The card. Its words are those of the sheet on the Mac. No button is the default one, so Return presses
    /// nothing, and Escape and the close box are Cancel. No text is cut: every part wraps, and the lines scroll.
    sealed class PressWindow : Form {
        Choice choice = Choice.Cancel;
        readonly RichTextBox text = new() {
            ReadOnly = true, DetectUrls = false, Dock = DockStyle.Fill, BorderStyle = BorderStyle.FixedSingle,
            ScrollBars = RichTextBoxScrollBars.Vertical, WordWrap = true, RightToLeft = RightToLeft.No,
            ShortcutsEnabled = false, AccessibleName = "Card to confirm", TabIndex = 0
        };
        readonly Button approve;

        public static Choice Ask(nint owner, PressCard card) {
            if (owner == 0 || Control.FromHandle(owner) is not { IsDisposed: false } window) return Choice.Cancel;
            using var form = new PressWindow(card);
            form.ShowDialog(window);
            return form.choice;
        }

        PressWindow(PressCard card) {
            Font = SystemFonts.MessageBoxFont ?? Font;
            var bold = new Font(Font, FontStyle.Bold);
            ClientSize = new Size(520, 460);
            MinimumSize = new Size(360, 320);
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = MaximizeBox = ShowInTaskbar = ShowIcon = false;
            Padding = new Padding(16);
            AcceptButton = null;

            var cancel = Word("Cancel", Choice.Cancel);
            // A job card has its own word and nothing to decline.
            approve = Word(card.Yes ?? "Approve", Choice.Approve);
            approve.Enabled = false;
            CancelButton = cancel;
            var buttons = new FlowLayoutPanel {
                Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft, WrapContents = true,
                Margin = new Padding(0, 12, 0, 0)
            };
            if (card.Yes == null) buttons.Controls.Add(Word("Decline", Choice.Decline));
            buttons.Controls.Add(approve);
            buttons.Controls.Add(cancel);

            var rows = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4 };
            rows.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            rows.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            rows.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            rows.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            rows.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            rows.Controls.Add(Words(card.Title, bold), 0, 0);
            rows.Controls.Add(Words(card.Label ?? "", Font), 0, 1);
            rows.Controls.Add(text, 0, 2);
            rows.Controls.Add(buttons, 0, 3);
            Controls.Add(rows);

            // A label stands at the left edge in bold and every line of its text is indented under it, those after
            // a line feed and wrapped lines too, so that text of an agent never stands where a label stands.
            foreach (var line in card.Lines) {
                Add(string.Join(" ", line.Label.Split('\r', '\n', '\u0085', '\u2028', '\u2029')), bold, 0);
                Add(line.Text, Font, 18);
            }
            text.Select(0, 0);
            text.VScroll += (_, _) => Look();
            text.Resize += (_, _) => Look();
            Shown += (_, _) => {
                // The text has the keys, so no button is pressed by Return or by the space bar.
                ActiveControl = text;
                Look();
            };
        }

        Button Word(string word, Choice answer) {
            var button = new Button {
                Text = word, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowOnly, UseMnemonic = false,
                AutoEllipsis = false, Margin = new Padding(8, 0, 0, 0)
            };
            button.Click += (_, _) => {
                choice = answer;
                Close();
            };
            return button;
        }

        // A label that wraps at the width of the window and grows downwards.
        Label Words(string words, Font font) {
            var label = new Label {
                Text = words, Font = font, AutoSize = true, UseMnemonic = false, AutoEllipsis = false,
                Margin = new Padding(0, 0, 0, 8), Visible = words.Length > 0
            };
            void Fit() => label.MaximumSize = new Size(Math.Max(100, ClientSize.Width - Padding.Horizontal), 0);
            Fit();
            Resize += (_, _) => Fit();
            return label;
        }

        void Add(string words, Font font, int indent) {
            int from = text.TextLength;
            text.AppendText(words + "\n");
            text.Select(from, text.TextLength - from);
            text.SelectionFont = font;
            text.SelectionIndent = indent;
            text.SelectionHangingIndent = 0;
            text.SelectionAlignment = HorizontalAlignment.Left;
            text.Select(text.TextLength, 0);
        }

        /// The word of the card is enabled only once the end of the text has been in view.
        void Look() {
            if (!approve.Enabled && text.GetPositionFromCharIndex(text.TextLength).Y < text.ClientSize.Height)
                approve.Enabled = true;
        }
    }
#endif

    /// The owner in front of this computer: Windows Hello where the computer has it, else the password of the
    /// present user, which Windows checks.
    [SupportedOSPlatform("windows")]
    static class Presence {
        public static async Task<bool> Prove(nint window, string reason, CancellationToken token) {
            // UserConsentVerificationResult: 0 verified, 1 no device, 2 not set up, 3 off by policy.
            int? hello = await Hello(window, reason, token);
            if (hello is null or 1 or 2 or 3) return await Task.Run(() => Password(window, reason), token);
            return hello == 0;
        }

        // UserConsentVerifier through its interface for a window of a desktop app. The app is built without the
        // projection of the Windows Runtime, so the calls go through the tables of the interfaces.
        static async Task<int?> Hello(nint window, string reason, CancellationToken token) {
            const string type = "Windows.Security.Credentials.UI.UserConsentVerifier";
            IntPtr name = 0, message = 0, factory = 0, operation = 0, info = 0;
            try {
                var interop = new Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"); // IUserConsentVerifierInterop
                var result = new Guid("FD596FFD-2318-558F-9DBE-D21DF43764A5"); // IAsyncOperation of the result
                var state = new Guid("00000036-0000-0000-C000-000000000046"); // IAsyncInfo
                if (WindowsCreateString(type, (uint)type.Length, out name) != 0 ||
                    WindowsCreateString(reason, (uint)reason.Length, out message) != 0 ||
                    RoGetActivationFactory(name, ref interop, out factory) != 0 ||
                    Slot<Request>(factory, 6)(factory, window, message, ref result, out operation) != 0 ||
                    Marshal.QueryInterface(operation, ref state, out info) != 0) return null;
                while (true) {
                    // AsyncStatus: 0 started, 1 completed, 2 cancelled, 3 error.
                    if (Slot<Read>(info, 7)(info, out int status) != 0) return null;
                    if (status == 1) break;
                    if (status != 0) return 6;
                    try { await Task.Delay(100, token); }
                    catch (OperationCanceledException) {
                        // Takes the prompt of Windows away.
                        Slot<Call>(info, 9)(info);
                        return 6;
                    }
                }
                return Slot<Read>(operation, 8)(operation, out int answer) == 0 ? answer : null;
            } catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) {
                return null;
            } finally {
                foreach (IntPtr one in new[] { info, operation, factory })
                    if (one != 0) Marshal.Release(one);
                if (message != 0) WindowsDeleteString(message);
                if (name != 0) WindowsDeleteString(name);
            }
        }

        static T Slot<T>(IntPtr self, int slot) where T : Delegate =>
            Marshal.GetDelegateForFunctionPointer<T>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(self), slot * IntPtr.Size));

        // Without Windows Hello: the password, which only LogonUser checks, and only for the present user.
        static bool Password(nint window, string reason) {
            var info = new CredUiInfo {
                Size = Marshal.SizeOf<CredUiInfo>(), Parent = window, Message = reason, Caption = "Luma"
            };
            uint package = 0;
            bool save = false;
            const int CREDUIWIN_ENUMERATE_CURRENT_USER = 0x200, CRED_PACK_PROTECTED_CREDENTIALS = 0x1;
            if (CredUIPromptForWindowsCredentialsW(ref info, 0, ref package, IntPtr.Zero, 0, out IntPtr packed,
                    out uint size, ref save, CREDUIWIN_ENUMERATE_CURRENT_USER) != 0) return false;
            char[] user = new char[514], domain = new char[514], password = new char[514];
            char[] account = new char[514], realm = new char[514];
            try {
                int users = user.Length, domains = domain.Length, passwords = password.Length;
                if (!CredUnPackAuthenticationBufferW(CRED_PACK_PROTECTED_CREDENTIALS, packed, size, user, ref users,
                        domain, ref domains, password, ref passwords)) return false;
                // The name comes as DOMAIN\name or name@domain. A plain name is one of this computer.
                if (domain[0] == 0 && CredUIParseUserNameW(user, account, account.Length, realm, realm.Length) == 0)
                    (user, domain) = (account, realm);
                if (domain[0] == 0 && Array.IndexOf(user, '@') < 0) domain[0] = '.';
                const int LOGON32_LOGON_INTERACTIVE = 2;
                if (!LogonUserW(user, domain[0] == 0 ? null : domain, password, LOGON32_LOGON_INTERACTIVE, 0,
                        out IntPtr token)) return false;
                try {
                    using var who = new WindowsIdentity(token);
                    using var me = WindowsIdentity.GetCurrent();
                    return who.User != null && who.User == me.User;
                } finally {
                    CloseHandle(token);
                }
            } finally {
                Array.Clear(password);
                for (int at = 0; at < size; at++) Marshal.WriteByte(packed, at, 0);
                Marshal.FreeCoTaskMem(packed);
            }
        }

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate int Request(IntPtr self, IntPtr window, IntPtr message, ref Guid type, out IntPtr operation);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate int Read(IntPtr self, out int value);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate int Call(IntPtr self);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct CredUiInfo {
            public int Size;
            public IntPtr Parent;
            public string Message, Caption;
            public IntPtr Banner;
        }

        [DllImport("combase.dll", CharSet = CharSet.Unicode)]
        static extern int WindowsCreateString(string text, uint length, out IntPtr made);
        [DllImport("combase.dll")]
        static extern int WindowsDeleteString(IntPtr text);
        [DllImport("combase.dll")]
        static extern int RoGetActivationFactory(IntPtr type, ref Guid face, out IntPtr factory);
        [DllImport("credui.dll", CharSet = CharSet.Unicode)]
        static extern int CredUIPromptForWindowsCredentialsW(ref CredUiInfo info, int error, ref uint package,
            IntPtr given, uint givenSize, out IntPtr packed, out uint size, ref bool save, int flags);
        [DllImport("credui.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool CredUnPackAuthenticationBufferW(int flags, IntPtr packed, uint size, [Out] char[] user,
            ref int users, [Out] char[] domain, ref int domains, [Out] char[] password, ref int passwords);
        [DllImport("credui.dll", CharSet = CharSet.Unicode)]
        static extern int CredUIParseUserNameW([In] char[] name, [Out] char[] user, int users, [Out] char[] domain,
            int domains);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool LogonUserW([In] char[] user, [In] char[]? domain, [In] char[] password, int kind,
            int provider, out IntPtr token);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr handle);
    }
}
