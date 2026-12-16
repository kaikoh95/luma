using System.Drawing.Drawing2D;

namespace Luma;

sealed partial class MainWindow : Form {
    static readonly Color Ink = Color.FromArgb(32,39,37), Teal = Color.FromArgb(8,127,115),
        Cloud = Color.FromArgb(248,248,245), Mist = Color.FromArgb(232,244,240), Muted = Color.FromArgb(92,105,100);
    static float scale = 1;
    static int Px(int points) => (int)Math.Round(points * scale);
    static int Dip(int pixels) => (int)Math.Round(pixels / scale);
    readonly Image orb;
    readonly Desktop desktop;
    readonly System.Windows.Forms.Timer poll = new() { Interval = 3000 }, monitor = new() { Interval = 900 };
    readonly Dictionary<string,Button> nav = [];
    readonly ToolTip shortcuts = new();
    Hub? hub;
    Snapshot? state;
    bool busy, auto;
    long lastActivity, lastCheck;
    string clipDraft = "";
    readonly ClipWatch copies = new();
    string page = "Companion", stamp = "", answer = "";
    FlowLayoutPanel feed = null!;
    Label provider = null!, status = null!, header = null!, online = null!, agentHint = null!;
    RadioButton chatOption = null!, agentOption = null!;
    ComposerMode mode = new();
    Surface compose = null!;
    bool agentVisible;
    TextBox input = null!;
    ComboBox devices = null!;

    sealed class Surface : Panel {
        public Surface() { DoubleBuffered = true; BackColor = Color.White; }
        protected override void OnResize(EventArgs e) {
            base.OnResize(e);
            if (Width < 32 || Height < 32) return;
            using GraphicsPath path = new();
            int d = 26;
            path.AddArc(0,0,d,d,180,90);
            path.AddArc(Width-d,0,d,d,270,90);
            path.AddArc(Width-d,Height-d,d,d,0,90);
            path.AddArc(0,Height-d,d,d,90,90);
            path.CloseFigure();
            var old = Region;
            Region = new Region(path);
            old?.Dispose();
        }
    }

    public MainWindow(ScreenPage? initial = null) {
        progress = new(OnProgress);
        AutoScaleMode = AutoScaleMode.None;
        scale = DeviceDpi / 96f;
        Text = "Luma";
        Font = Face(10);
        BackColor = Cloud;
        ForeColor = Ink;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(Px(850),Px(640));
        var area = Screen.PrimaryScreen!.WorkingArea;
        ClientSize = new Size(Math.Min(Px(1000),area.Width-Px(32)),Math.Min(Px(740),area.Height-Px(62)));
        using var stream = typeof(MainWindow).Assembly.GetManifestResourceStream("Luma.orb.png")!;
        using var image = Image.FromStream(stream);
        orb = new Bitmap(image);
        desktop = new Desktop(this,RememberText);
        ClipboardFiles.Prune();
        poll.Tick += async (_,_) => await Run();
        Activated += (_,_) => { foreground=true; Activity(); FollowProgress(); };
        Deactivate += (_,_) => { foreground=false; progress.Stop(); ScheduleCloudPoll(); };
        VisibleChanged += (_,_) => { FollowProgress(); ScheduleCloudPoll(); };
        Resize += (_,_) => { FollowProgress(); ScheduleCloudPoll(); };
        KeyPreview = true;
        KeyDown += (_,_) => Activity();
        monitor.Tick += async (_,_) => await ObserveCopy();
        Shown += async (_,_) => {
            try {
                if (Vault.Read<Session>("session.bin") is Session saved) {
                    hub = new Hub(saved);
                    if (saved.ChatId != hub.Session.ChatId) {
                        try { SaveSession(hub.Session); }
                        catch { /* The pairing still works in memory. */ }
                    }
                }
            } catch { PairView("Windows could not read the saved connection. Pair again."); return; }
            if (hub == null) PairView();
            else Dashboard();
            if (initial.HasValue) BeginInvoke(() => OpenScreen(initial.Value));
            if (hub != null) await Run();
        };
        FormClosing += (_,e) => {
            if (desktop.Timers > 0 && e.CloseReason == CloseReason.UserClosing &&
                !Confirm("Closing Luma stops your timers. Close anyway?")) e.Cancel = true;
        };
        FormClosed += (_,_) => { foreground=false; progress.Stop(); poll.Dispose(); monitor.Dispose(); shortcuts.Dispose(); hub?.Dispose(); orb.Dispose(); };
    }

    static Font Face(float size, bool bold = false) => new("Segoe UI", size, bold ? FontStyle.Bold : FontStyle.Regular);
    static void SaveSession(Session session) => Vault.Write("session.bin",session);
    static T Put<T>(Control parent, T child, int x, int y, int width, int height) where T : Control {
        child.SetBounds(Px(x),Px(y),Px(width),Px(height));
        parent.Controls.Add(child);
        return child;
    }
    static void Empty(Control parent) { while (parent.Controls.Count > 0) parent.Controls[0].Dispose(); }
    static Label LabelFor(Control parent, string text, int x, int y, int width, int height,
        float size = 10, bool bold = false, Color? color = null) =>
        Put(parent, new Label { Text = text, Font = Face(size,bold), ForeColor = color ?? Ink, AutoEllipsis = true,
            UseMnemonic = false, TextAlign = ContentAlignment.MiddleLeft }, x,y,width,height);

    static Button Btn(Control parent, string text, int x, int y, int w, int h, Action click, bool accent = false) {
        var result = Put(parent, new Button { Text = text, Font = Face(10,true), Cursor = Cursors.Hand,
            UseMnemonic = false, BackColor = accent ? Teal : Mist, ForeColor = accent ? Color.White : Teal,
            FlatStyle = FlatStyle.Flat, UseVisualStyleBackColor = false }, x,y,w,h);
        result.FlatAppearance.BorderSize = 0;
        result.Click += (_,_) => {
            if (result.FindForm() is MainWindow window) window.Activity();
            click();
        };
        return result;
    }

    // Only interaction timestamps in this window affect polling. Never inspect
    // other apps or retain keyboard input.
    void Activity() {
        lastActivity = Environment.TickCount64;
        ScheduleCloudPoll();
    }

    void ScheduleCloudPoll() {
        if (busy || hub?.Cloud!=true || !poll.Enabled || IsDisposed || Disposing) return;
        long now = Environment.TickCount64;
        bool foreground = Visible && ActiveForm==this && WindowState!=FormWindowState.Minimized;
        poll.Interval = CloudPolling.Delay(state,foreground,now-lastActivity,now-lastCheck);
    }

    void Orb(Control parent, int x, int y, int size) =>
        Put(parent, new PictureBox { Image = orb, SizeMode = PictureBoxSizeMode.Zoom }, x,y,size,size);
    bool Confirm(string text) => MessageBox.Show(this, text, "Luma", MessageBoxButtons.YesNo,
        MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
    static string Summary(Exception error) => error switch {
        UserError => error.Message,
        HttpRequestException => "Cannot reach the coordinator. Check your connection and pairing.",
        TaskCanceledException => "The coordinator took too long. Check History on the coordinator before retrying.",
        UnauthorizedAccessException => "Access denied. Choose a folder you can use, or cancel to skip.",
        IOException => "Windows could not save the change.",
        _ => "This operation could not be completed. Please try again."
    };

    void PairView(string message = "") {
        progress.Stop();
        liveFields = null;
        pauseAction = null;
        pendingReceipt = null;
        connected = false;
        shortcuts.RemoveAll();
        mode = new();
        poll.Stop(); StopMonitor();
        state = null; turn = null; turnJob = null; restoredTarget = null; stamp = answer = clipDraft = writingDraft = routineDraft = "";
        Empty(this);
        var panel = Put(this, new Panel { Dock = DockStyle.Fill }, 0,0,Dip(ClientSize.Width),Dip(ClientSize.Height));
        var card = Put(panel, new Surface(), 0,0,536,566);
        void CenterCard() => card.Location = new((panel.Width-card.Width)/2,(panel.Height-card.Height)/2);
        CenterCard();
        panel.Resize += (_,_) => CenterCard();
        Orb(card,230,15,76);
        LabelFor(card,"Meet Luma",44,92,448,44,22,true).TextAlign = ContentAlignment.MiddleCenter;
        LabelFor(card,"Join a coordinator or start one on this PC.",44,135,448,30,11,false,Muted).TextAlign = ContentAlignment.MiddleCenter;
        LabelFor(card,"Name this PC",44,184,258,22,10,true);
        Btn(card,"Review PC access",307,169,185,36,() => AccessGuide(this));
        var name = Put(card,new TextBox { Text=Environment.MachineName, MaxLength=60, AccessibleName="Device name" },44,211,448,30);
        LabelFor(card,"Paste your invitation from the coordinator.",44,249,448,26,10,true);
        var link = Put(card,new TextBox { UseSystemPasswordChar=true, MaxLength=2048,
            AccessibleName="Pairing link", PlaceholderText="Paste the luma://pair link" },44,278,448,28);
        const string notice = "Shares new text while Luma runs, plus images and eligible files on direct connections. Filters can miss private items.";
        var sync = Put(card,new CheckBox { Text="Sync clipboard with my account",Font=Face(10,true),
            Checked=true,AccessibleDescription=notice },44,313,448,28);
        LabelFor(card,notice,44,342,448,48,10,false,Muted);
        var info = LabelFor(card,message.Length > 0 ? message :
            "Your account can run actions here. Luma shares CPU, memory and disk usage.",44,391,448,48,10,false,Muted);
        AcceptButton = Btn(card,"Connect to coordinator",44,448,448,46,async () => {
            if (busy) return;
            Hub? candidate = null;
            busy = true;
            try {
                var invite = Invite.Parse(link.Text);
                if (string.IsNullOrWhiteSpace(name.Text)) throw new UserError("Choose a name for this PC.");
                if (invite.Endpoint == TaskRelay.Origin && !Confirm("Use encrypted cloud tasks?\n\nTasks and resource reports travel through Luma’s relay. It can see routing IDs, timing and message sizes. Your coordinator can read requests.\n\n" +
                    (sync.Checked ? "New clipboard text will sync with your account on supported coordinators. You can download shared files. This PC won’t upload files or images." :
                    "Clipboard sync will be off on this PC."))) return;
                info.Text = "Connecting…";
                sync.Enabled = false;
                candidate = new Hub(new Session(invite.Endpoint,invite.Pin,"",""));
                await candidate.Pair(invite.Code,name.Text.Trim(),sync.Checked);
                try { SaveSession(candidate.Session); }
                catch { try { await candidate.Unpair(); } catch { } throw; }
                hub = candidate;
                candidate = null;
                Dashboard();
            } catch (Exception error) { info.Text = Summary(error); }
            finally { candidate?.Dispose(); busy=false; if (!sync.IsDisposed) sync.Enabled=true; }
            if (hub != null) await Run();
        },true);
        CoordinatorButton(card,44,508,282,info);
        Btn(card,"Settings",338,508,154,40,LinkSettings);
        link.Focus();
    }

    void Dashboard() {
        AcceptButton = null;
        Empty(this);
        nav.Clear();
        page = "Companion";
        selectedGoal = null;
        var side = Put(this,new Panel { BackColor=Color.White },0,0,200,Dip(ClientSize.Height));
        side.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Bottom;
        Orb(side,22,23,39);
        LabelFor(side,"Luma",72,18,118,50,19,true);
        var links = Put(side,new Panel { AutoScroll=true,BackColor=Color.White },0,76,200,Dip(side.Height)-216);
        links.Anchor = AnchorStyles.Left | AnchorStyles.Top | AnchorStyles.Bottom;
        int index = 0;
        foreach (var destination in ScreenLinks.Sidebar) {
            var label = PageTitle(destination);
            var button = Btn(links,"    "+label,10,index*41,172,39,() => OpenScreen(destination));
            button.AccessibleDescription = $"Ctrl+{++index}";
            shortcuts.SetToolTip(button,$"{label}    {button.AccessibleDescription}");
            button.TextAlign = ContentAlignment.MiddleLeft;
            if (destination!=ScreenPage.Settings) nav[label] = button;
        }
        identity = LabelFor(side,"",22,Dip(side.Height)-134,158,28,10,true);
        identity.Anchor = AnchorStyles.Left | AnchorStyles.Bottom;
        online = LabelFor(side,"Connecting…",22,Dip(side.Height)-105,160,30,10,true,Teal);
        online.Anchor = AnchorStyles.Left | AnchorStyles.Bottom;
        Btn(side,"Disconnect",20,Dip(side.Height)-64,154,38,async () => await Disconnect())
            .Anchor = AnchorStyles.Left | AnchorStyles.Bottom;
        var shell = Put(this,new Panel(),228,16,Dip(ClientSize.Width)-252,Dip(ClientSize.Height)-32);
        shell.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
        int width = Dip(shell.Width);
        header = LabelFor(shell,"Companion",0,0,width-312,49,19,true);
        shortcuts.SetToolTip(header,"Refresh this page    Ctrl+R");
        header.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        devices = Put(shell,new ComboBox { DropDownStyle=ComboBoxStyle.DropDownList, AccessibleName="Target device" },
            width-274,14,258,35);
        devices.Anchor = AnchorStyles.Top | AnchorStyles.Right;
        devices.DropDownWidth = Px(455);
        devices.SelectionChangeCommitted += (_,_) => BeginInvoke(() => {
            Activity();
            if (state != null && devices.SelectedItem is Device target) {
                status.Text = TargetInfo(target);
                Draw(true);
            }
        });
        Btn(shell,"ⓘ",width-308,9,28,31,ShowCapabilities).Anchor = AnchorStyles.Top | AnchorStyles.Right;
        status = LabelFor(shell,"Connecting to the coordinator…",0,53,width-15,34,10,false,Muted);
        status.LiveSetting = System.Windows.Forms.Automation.AutomationLiveSetting.Polite;
        status.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        feed = Put(shell,new FlowLayoutPanel { AutoScroll=true, WrapContents=false, FlowDirection=FlowDirection.TopDown },
            0,96,width,Dip(shell.Height)-226);
        feed.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
        compose = Put(shell,new Surface(),0,Dip(shell.Height)-117,width-16,113);
        compose.Anchor = AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
        provider = LabelFor(compose,"Checking AI provider…",20,62,Dip(compose.Width)-40,43,10,true,Teal);
        provider.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        input = Put(compose,new TextBox { BorderStyle=BorderStyle.None, Font=Face(12), MaxLength=2000,
            AccessibleName="Ask Luma", PlaceholderText="Ask Luma to do something…" },20,23,Dip(compose.Width)-166,30);
        input.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        input.KeyDown += async (_,e) => {
            if (e.KeyCode != Keys.Enter) return;
            e.SuppressKeyPress = true;
            await Ask();
        };
        send = Btn(compose,"Send  →",Dip(compose.Width)-110,14,96,44,async () => await Ask(),true);
        send.Anchor = AnchorStyles.Top | AnchorStyles.Right;
        agentVisible = false;
        chatOption = ModeOption("Chat",16,false);
        agentOption = ModeOption("Agent",103,true);
        agentHint = LabelFor(compose,"",203,103,Dip(compose.Width)-220,50,10,false,Muted);
        agentHint.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        chatOption.Visible = agentOption.Visible = agentHint.Visible = false;
        input.TextChanged += (_,_) => ShowAgent();
        provider.LiveSetting = System.Windows.Forms.Automation.AutomationLiveSetting.Polite;
        shell.SizeChanged += (_,_) => { if (state != null) Draw(true); };
        lastActivity = lastCheck = Environment.TickCount64;
        poll.Interval = hub!.Cloud ? CloudPolling.Active : 3000;
        poll.Start();
        input.Focus();
    }

    async Task Disconnect() {
        if (busy || hub == null || !Confirm("Unpair this PC? Your Luma notes will stay on this PC.")) return;
        progress.Stop();
        busy = true;
        try { await hub.Unpair(); }
        catch (Revoked) { }
        catch { if (!Confirm("The coordinator is unavailable. Forget this connection locally? Remove this PC from the coordinator later.")) return; }
        finally { busy = false; }
        Reset("This PC is disconnected.");
    }

    void Reset(string message) {
        progress.Stop();
        hub?.Dispose(); hub = null;
        try { Vault.Forget(); }
        catch { message = "Windows couldn’t remove the saved session file."; }
        PairView(message);
    }

    async Task Run(Func<Task>? action = null,bool refreshOnly = false) {
        if (busy || hub == null) return;
        // Windows notes are local and can be refreshed while disconnected.
        if (refreshOnly && page=="Notes" && state!=null) {
            stamp = "";
            Draw();
            return;
        }
        busy = true;
        bool refreshing = false;
        var requestedPage = page;
        try {
            if (refreshOnly) header.Text = page+"  ·  Refreshing…";
            else if (action != null) await action();
            refreshing = true;
            var previous=state;
            state = await hub.State(reportResources:!refreshOnly);
            connected = true;
            FollowProgress();
            if (hub.Session.AutoRunAccount != null && !hub.ReceivesApproved(state))
                throw new UserError("The paired account changed. Disconnect and pair this PC again.");
            // Ctrl+R only reads. Leave resource reports and already-approved
            // actions on their normal polling schedule.
            if (!refreshOnly) {
                if (!hub.Cloud) _ = hub.Resources.ReportIfDue(Environment.TickCount64);
                var approved = await hub.RunApproved(state,desktop.Execute,SaveSession);
                if (approved != null) {
                    status.Text = approved.Result;
                    state = await hub.State();
                    FollowProgress();
                }
            }
            online.Text = hub.Cloud ? "●  Cloud tasks" : "●  Connected";
            online.ForeColor = Teal;
            if (status.Text.StartsWith("Connecting") || status.Text.StartsWith("Cannot reach"))
                status.Text = "Send a request to one of your devices. Shared devices require review.";
            SyncMonitor();
            if (page=="Clipboard" && hub.Cloud && state.ClipSync) {
                try { state=await hub.LoadCloudClips(state,previous); }
                catch { older=null; Draw(); throw; }
            }
            if (refreshOnly && page==requestedPage) stamp = ""; // Repaint without resetting scroll.
            try { if (!refreshOnly || page=="Companion") await RefreshChat(); }
            finally { Draw(); }
        } catch (Revoked) { Reset("The coordinator removed this pairing. Create a new link to reconnect."); }
        catch (Exception error) {
            if (refreshing) {
                connected = false;
                monitor.Stop();
                progress.Stop();
                UpdateLiveLabels();
                // A stale receipt remains readable while offline.
                if (turn?.Resumable==true && feed.Controls.Find("TurnContinue",true).FirstOrDefault() is Control resume) {
                    resume.Enabled = false;
                    stamp = "";
                }
            }
            if (error is HttpRequestException or TaskCanceledException) {
                connected=false;
                monitor.Stop();
                online.Text = "●  Reconnecting";
                online.ForeColor = Muted;
            }
            status.Text = Summary(error);
        } finally {
            busy = false;
            if (refreshOnly && !header.IsDisposed) header.Text = page;
            if (!refreshOnly && refreshing && hub?.Cloud==true && poll.Enabled && !IsDisposed && !Disposing) {
                lastCheck = Environment.TickCount64;
                // Anchor the next poll to this refresh, including manual actions.
                poll.Stop();
                poll.Start();
                ScheduleCloudPoll();
            }
            if (!refreshOnly) RefreshIfPending();
        }
    }

    void Draw(bool reset = false) {
        if (state == null) return;
        if (page != "Clipboard") {
            older = null;
            if (state.ClipsLoaded) state=state with { Clips=[], ClipCursor=null, ClipsLoaded=false };
        }
        FollowProgress();
        ShowAgent();
        send.Text = turn?.Active == true ? "Steer…" : "Send  →";
        string version = $"{page}|{turn}|{auto}|{autoMedia}|{state.ClipSync}|{state.ClipSyncV1}|{state.ClipsLoaded}|{state.ClipRetentionDays}|{state.ClipCursor}|{state.ClipRevision}|{answer}|" +
            $"{connected}|{turn!=null && hub?.CanContinue(state,turn)==true}|" +
            string.Join('|',state.Offers.Select(o => o.ToString())) + "|" +
            DirectoryStamp() + "|" + (page == "Usage" ? UsageStamp() : page == "Chats" ? ChatsStamp() : "") +
            string.Join(';',state.Jobs.Select(j => j.Id+j.Status)) + "|" +
            string.Join(';',state.Clips.Select(c => c.Id)) + (page == "Goals" ? GoalStamp() : "") +
            (page == "Schedules" ? GoalStamp() + string.Join('|',state.Schedules?.Select(s=>s.ToString()) ?? []) : "");
        if (!reset && version == stamp) return;
        stamp = version;
        string? selected = restoredTarget ?? (devices.SelectedItem switch {
            Device choice => choice.Id, null => null, _ => ""
        });
        restoredTarget = null;
        var device = state.Target(selected);
        if (device == null && selected != "")
            status.Text = "The previous device is unavailable. Choose a device before sending.";
        identity.Text = state.Account?.Name ?? "This PC";
        devices.BeginUpdate();
        devices.Items.Clear();
        if (device == null) devices.Items.Add("Choose a device…");
        devices.Items.AddRange(state.Targets.ToArray());
        if (device == null) devices.SelectedIndex = 0;
        else devices.SelectedItem = device;
        devices.EndUpdate();
        send.Enabled = device != null;
        header.Text = page;
        int pending = state.Jobs.Count(j => j.Target == state.Self && j.Status == "pending");
        nav["Companion"].Text = pending > 0 ? $"    Companion  ·  {pending}" :
            turn?.Active == true ? "    Companion  ·  ●" : "    Companion";
        if (nav.TryGetValue("Clipboard",out var clips)) clips.Text = (auto || autoMedia) ? "    Clipboard  ·  On" : "    Clipboard";
        foreach (var (name,button) in nav) {
            button.BackColor = name == page ? Mist : Color.White;
            button.ForeColor = name == page ? Teal : Muted;
        }
        // Watch packets update labels in place. If normal polling replaces a
        // card, restore focus only on the same control of the same turn.
        bool focusReceipt = page == "Companion" && turn != null && feed.ContainsFocus &&
            ReceiptToggle() is { Focused:true } toggle && Equals(toggle.Tag,turn.ReceiptKey());
        var reading = page=="Companion" && feed.ContainsFocus &&
            feed.Controls.Find("ChatReceipt",true).FirstOrDefault() is TextBox { Focused:true } oldReceipt
            ? (oldReceipt.Tag,oldReceipt.SelectionStart,oldReceipt.SelectionLength) : default;
        var focusAction = page=="Companion" && turn!=null && feed.ContainsFocus
            ? new[] { "TurnStop","TurnSteer","TurnPause","TurnContinue" }.FirstOrDefault(name =>
                feed.Controls.Find(name,true).Any(c=>c.Focused && Equals(c.Tag,turn.ReceiptKey()))) : null;
        var focusChat = page=="Chats" && feed.ContainsFocus
            ? feed.Controls.Find("ChooseChat",true).FirstOrDefault(c=>c.Focused)?.Tag : null;
        (int Start,int Length)? editing = page=="Clipboard" && feed.ContainsFocus &&
            feed.Controls.Find("ClipDraft",true).FirstOrDefault() is TextBox { Focused:true } draft
            ? (draft.SelectionStart,draft.SelectionLength) : null;
        var scroll = reset ? 0 : -feed.AutoScrollPosition.Y;
        feed.SuspendLayout();
        try {
            liveFields = null;
            pauseAction = null;
            Empty(feed);
            int width = Dip(feed.Width-SystemInformation.VerticalScrollBarWidth)-8;
            if (page == "Companion") RenderActivity(width);
            else if (page == "Chats") RenderChats(width);
            else if (page == "Clipboard") RenderClipboard(width);
            else if (page == "Goals") RenderGoals(width);
            else if (page == "Usage") RenderUsage(width);
            else if (page == AccountPage) RenderAccount(width);
            else if (page == "Schedules") RenderSchedules(width);
            else RenderNotes(width);
        } finally {
            feed.ResumeLayout(true);
            feed.AutoScrollPosition = new Point(0,scroll);
            if (focusReceipt) ReceiptToggle()?.Focus();
            if (focusAction!=null) feed.Controls.Find(focusAction,true).FirstOrDefault()?.Focus();
            if (focusChat!=null) feed.Controls.Find("ChooseChat",true).FirstOrDefault(c=>Equals(c.Tag,focusChat))?.Focus();
            if (editing is {} selection && feed.Controls.Find("ClipDraft",true).FirstOrDefault() is TextBox editor) {
                editor.Focus();
                editor.Select(selection.Start,selection.Length);
            }
            if (reading.Tag!=null && feed.Controls.Find("ChatReceipt",true).FirstOrDefault() is TextBox field &&
                Equals(reading.Tag,field.Tag)) {
                field.Select(reading.SelectionStart,reading.SelectionLength);
                field.Focus();
                field.ScrollToCaret();
            }
        }
    }

    Surface Card(int width,int height) {
        var card = new Surface { Width=Px(width),Height=Px(height),Margin=new Padding(0,0,0,12) };
        feed.Controls.Add(card);
        return card;
    }
    string DeviceName(string id) => id == state?.Self ? "This PC" :
        state?.Devices.FirstOrDefault(d => d.Id == id)?.Destination ?? "Disconnected device";

    void RenderReceipt(int width,Job job) {
        string outcome = job.Status switch {
            "done" => "Completed", "failed" => "Failed", "declined" => "Declined",
            "cancelled" => "Cancelled", _ => "Expired"
        };
        string heading = $"{outcome}  ·  {DeviceName(job.Target)}";
        string text = string.IsNullOrEmpty(job.Result) ? "No result text was returned." : job.Result.ReplaceLineEndings();
        int measured = TextRenderer.MeasureText(text,Font,
            new Size(Px(width-44)-SystemInformation.VerticalScrollBarWidth,int.MaxValue),
            TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix | TextFormatFlags.TextBoxControl).Height;
        int height = Math.Clamp(Dip(measured)+10,34,110);
        var card = Card(width,90+height);
        LabelFor(card,heading,18,10,width-36,28,11,true,
            job.Status=="done" ? ReceiptInk : Color.FromArgb(143,69,24));
        LabelFor(card,job.Summary,18,39,width-36,28,11,true);
        Put(card,new TextBox {
            Name="ChatReceipt",Tag=job.Id,AccessibleName="Action receipt  ·  "+heading,
            Text=text,ReadOnly=true,Multiline=true,ScrollBars=ScrollBars.Vertical,
            BorderStyle=BorderStyle.None,BackColor=Color.White,ForeColor=Ink
        },19,73,width-38,height);
    }

    void RenderActivity(int width) {
        var snapshot = state!;
        var receipt = snapshot.ChatReceipt(turn,turnJob);
        var tasks = snapshot.Jobs.OrderByDescending(j => j.Status == "pending" && j.Target == snapshot.Self);
        bool showTurn = turn != null && (turn.Active || turn.GoalId != null || turn.Agent != null);
        if (showTurn) RenderTurn(width,turn!);
        foreach (var offer in snapshot.Offers.Reverse()) RenderChoice(snapshot,offer,width);
        if (receipt != null) RenderReceipt(width,receipt);
        else if (answer != "") {
            var reply = Card(width,166);
            LabelFor(reply,"Luma",18,11,width-36,28,11,true,Teal);
            Put(reply,new TextBox { Text=answer, ReadOnly=true, Multiline=true, ScrollBars=ScrollBars.Vertical,
                BorderStyle=BorderStyle.None, BackColor=Color.White },20,46,width-40,106);
        }
        if (!showTurn && turn?.TurnUsage is { Calls: >= 0 } usage) {
            var details=Card(width,56);
            details.BackColor=Mist;
            RenderRunUsage(details,width,8,turn,usage);
        } else if (!showTurn && receipt == null && snapshot.Jobs.Length == 0 && answer == "" && snapshot.Offers.Length == 0) {
            var welcome = Card(width,348);
            Orb(welcome,(width-126)/2,25,126);
            LabelFor(welcome,"What can I do for you?",0,164,width,46,20,true).TextAlign = ContentAlignment.MiddleCenter;
            LabelFor(welcome,"Your paired devices are a request away.",0,217,width,30,11,false,Muted)
                .TextAlign = ContentAlignment.MiddleCenter;
            if (devices.SelectedItem is not Device target) return;
            var examples = Examples(target).Take(3).ToArray();
            int start = (width-159*examples.Length+11)/2;
            foreach (var (label,prompt) in examples) {
                Btn(welcome,label,start,269,148,42,() => { input.Text=prompt; input.Select(input.TextLength,0); input.Focus(); });
                start += 159;
            }
        }
        foreach (var job in tasks) {
            if (job.Id == receipt?.Id) continue;
            bool incoming = job.Target == snapshot.Self;
            bool pending = job.Status == "pending";
            var card = Card(width,pending ? 135 : 106);
            string line = $"{snapshot.Sender(job)}   →   {DeviceName(job.Target)}    ·    {job.CreatedAt.LocalDateTime:g}";
            LabelFor(card,line,18,10,width-145,22,9,false,Muted);
            LabelFor(card,job.Status.ToUpperInvariant(),width-120,10,101,22,9,true,pending ? Teal : Muted)
                .TextAlign = ContentAlignment.MiddleRight;
            LabelFor(card,job.Summary,18,34,width-36,33,12,true);
            if (!pending) {
                LabelFor(card,job.Result.Length > 0 ? job.Result : job.Text,18,68,width-36,23,10,false,Muted);
                continue;
            }
            if (incoming) {
                Btn(card,"Review",18,81,108,38,async () => await Review(job),true);
                Btn(card,"Decline",138,81,100,38,async () => await Run(async () => {
                    await hub!.Resolve(job,"declined"); status.Text = "Request declined.";
                }));
            } else {
                Btn(card,"Cancel",18,81,100,38,async () => await Run(async () => {
                    await hub!.Resolve(job,"cancelled"); status.Text = "Request cancelled.";
                }));
                LabelFor(card,job.ApprovedUntil > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() ? "Waiting for receipt" : "Waiting for approval",138,81,width-164,38,10,false,Muted);
            }
        }
    }

    async Task Review(Job job) {
        if (busy) return;
        using var dialog = new Form { Text="Review request", AutoScaleMode=AutoScaleMode.None, ClientSize=new Size(Px(520),Px(364)), MaximizeBox=false,
            MinimizeBox=false, FormBorderStyle=FormBorderStyle.FixedDialog, StartPosition=FormStartPosition.CenterParent,
            Font=Font, BackColor=Cloud, Icon=Icon };
        LabelFor(dialog,$"From {state!.Sender(job)}",22,8,476,44,10,true,Teal);
        LabelFor(dialog,job.Action switch {
            "window" => "Move the window behind Luma", "note" => "Save a note on this PC", "timer" => "Start a timer",
            "launch" => "Open a Windows app", "open_url" => "Open a link", "clipboard" => "Replace this PC’s clipboard",
            "maps" => "Search Bing Maps", _ => job.Action
        },22,49,474,40,16,true);
        Put(dialog,new TextBox { Text=job.Action=="timer" ? job.Value+" seconds" : job.Value,
            ReadOnly=true, Multiline=true, ScrollBars=ScrollBars.Vertical, BackColor=Color.White },24,105,472,174);
        dialog.CancelButton = Btn(dialog,"Back",254,301,105,42,() => dialog.DialogResult=DialogResult.Cancel);
        Btn(dialog,"Run on PC",370,301,126,42,() => dialog.DialogResult=DialogResult.OK,true);
        busy=true;
        DialogResult decision;
        try { decision=dialog.ShowDialog(this); } finally { busy=false; }
        if (decision != DialogResult.OK) return;
        await Run(async () => {
            var receipt = await hub!.Approve(job,desktop.Execute);
            status.Text = receipt.Result;
        });
    }

    static void TextBody(Control parent,string value,int width) {
        Put(parent,new TextBox { Text=value, Multiline=true, ReadOnly=true, BackColor=Color.White,
            ScrollBars=ScrollBars.Vertical, BorderStyle=BorderStyle.None },18,51,width-36,60);
    }

    void RenderNotes(int width) {
        List<Note> notes;
        try { notes = Vault.Read<List<Note>>("notes.bin") ?? []; }
        catch { status.Text = "Unable to read notes on this PC."; return; }
        if (notes.Count == 0) {
            LabelFor(Card(width,106),"Select this PC and ask Luma to “Note buy coffee” to save a note here.",
                18,18,width-36,66,12,true);
        }
        foreach (var note in notes) {
            var card = Card(width,122);
            LabelFor(card,note.Created.LocalDateTime.ToString("g"),18,9,width-223,28,9,false,Muted);
            Btn(card,"Copy",width-192,11,76,32,() => CopyText(note.Text));
            Btn(card,"Delete",width-104,11,86,32,() => {
                if (!Confirm("Delete this note from the PC?")) return;
                try { notes.Remove(note); Vault.Write("notes.bin",notes); Draw(true); }
                catch { status.Text = "Windows could not save the change."; }
            });
            TextBody(card,note.Text,width);
        }
    }
}
