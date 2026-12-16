using System.Diagnostics;

namespace Luma;

sealed partial class MainWindow {
    static string PageTitle(ScreenPage destination) => destination switch {
        ScreenPage.Home => "Companion",
        ScreenPage.Accounts or ScreenPage.Pair => AccountPage,
        _ => destination.ToString()
    };

    // Form-local shortcuts only. Do not intercept keys in a modal review,
    // in a device picker or during pairing. Ignore auto-repeat.
    protected override bool ProcessCmdKey(ref Message msg, Keys keyData) {
        if (keyData==(Keys.Control | Keys.R) && ActiveForm==this && Enabled && hub!=null &&
            !devices.DroppedDown && ActiveControl is not ComboBox { DroppedDown:true }) {
            if (!busy && (msg.LParam.ToInt64() & (1L << 30))==0)
                _ = Run(refreshOnly:true);
            return true;
        }
        if ((keyData & Keys.Modifiers)==Keys.Control && ActiveForm==this && Enabled &&
            hub!=null && state!=null && !devices.DroppedDown &&
            ScreenLinks.Shortcut((int)(keyData & Keys.KeyCode) - (int)Keys.D0) is {} destination) {
            if ((msg.LParam.ToInt64() & 0x40000000)==0) {
                Activity();
                OpenScreen(destination);
                if (nav.TryGetValue(page,out var selected)) selected.Focus();
            }
            return true;
        }
        return base.ProcessCmdKey(ref msg,keyData);
    }

    public void OpenScreen(ScreenPage destination) {
        // Do not dismiss an open approval dialog or rebuild an in-progress pairing form.
        if (!Enabled || IsDisposed || Disposing) return;
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (destination == ScreenPage.Settings) { LinkSettings(); return; }
        if (hub == null) return;
        page = PageTitle(destination);
        ShowPage();
    }

    void ShowPage() {
        selectedGoal = null;
        Draw(true);
        if (page=="Clipboard" && hub?.Cloud==true && state?.ClipSync==true && !busy) _=Run();
    }

    bool openingCoordinator, coordinatorOpened;

    void CoordinatorButton(Control parent,int x,int y,int width,Label info) {
        Button launch = null!;
        launch = Btn(parent,coordinatorOpened ? "Open dashboard" : "Start coordinator",x,y,width,40,async () => {
            if (openingCoordinator || (hub == null && busy)) return;
            openingCoordinator = true;
            launch.Enabled = false;
            info.Text = "Opening your local dashboard…";
            try {
                await Coordinator.Open();
                coordinatorOpened = true;
                if (!launch.IsDisposed) launch.Text = "Open dashboard";
                if (!info.IsDisposed) info.Text = "Find optional AI under Settings → Luma intelligence → Scan this computer on the dashboard.";
            } catch (Exception error) {
                if (!info.IsDisposed) info.Text = error is UserError ? error.Message : "Windows couldn’t open the coordinator. Check the extracted package.";
            } finally {
                openingCoordinator = false;
                if (!launch.IsDisposed) launch.Enabled = true;
            }
        });
    }

    void AccessGuide(IWin32Window owner) {
        var sharing = hub?.Cloud == true
            ? "Clipboard sync can share new text and download files through encrypted tasks. This PC won’t upload files or images. Stop Auto-text in Clipboard before copying private items."
            : "New pairings share new text by default, plus images and eligible files on direct connections. Uncheck Sync clipboard before connecting, or stop Auto-text and Auto-media in Clipboard. Filters can miss sensitive content.";
        MessageBox.Show(owner,
            "Pair only with a trusted account. While Luma is open, your account can save notes, start timers, replace clipboard text, open links and supported apps, and arrange windows. Other accounts need your review.\n\n" +
            "Your coordinator receives requests and CPU, memory and disk readings. " + sharing + "\n\n" +
            "Use Settings → Enable links only if you want Luma screen links to open here. If Windows blocks a request, skip it or try a regular app window. No administrator access is needed.\n\n" +
            "For optional AI, open Settings → Luma intelligence → Scan this computer on the coordinator.",
            "Access on this PC",MessageBoxButtons.OK,MessageBoxIcon.Information);
    }

    void LinkSettings() {
        using var dialog = new Form {
            Text="Settings", AutoScaleMode=AutoScaleMode.None, StartPosition=FormStartPosition.CenterParent,
            ClientSize=new Size(Px(510),Px(536)), BackColor=Cloud, ForeColor=Ink,
            ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.FixedDialog, MaximizeBox=false, MinimizeBox=false
        };
        Orb(dialog,24,24,42);
        LabelFor(dialog,"Screen links",82,19,394,49,17,true);
        LabelFor(dialog,"Open Luma from a link such as luma://open/goals. Links only show a screen. Pairing and device actions still need your confirmation.",
            26,77,458,77,10,false,Muted);
        var card = Put(dialog,new Surface(),24,162,462,90);
        var heading = LabelFor(card,"",16,7,432,28,11,true);
        var description = LabelFor(card,"",16,35,430,48,10,false,Muted);
        LinkState registration = LinkState.Unavailable;
        Button toggle = null!;
        toggle = Btn(dialog,"",24,271,210,42,() => {
            bool enable = registration == LinkState.Off;
            string question = enable
                ? "Let this copy of Luma open luma:// screen links for your Windows account?"
                : "Remove this copy of Luma’s screen links from your Windows account?";
            if (MessageBox.Show(dialog,question,"Luma",MessageBoxButtons.YesNo,MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            try { LinkRegistration.SetEnabled(enable); }
            catch (Exception) {
                MessageBox.Show(dialog,"Windows couldn’t update the link settings. Check your account permissions.",
                    "Luma",MessageBoxButtons.OK,MessageBoxIcon.Information);
            }
            UpdateState();
        },true);
        LabelFor(dialog,"Local coordinator",24,335,462,34,14,true);
        var info = LabelFor(dialog,"Start a coordinator on this PC or reopen its dashboard. Your current pairing stays the same.",
            24,371,462,54,10,false,Muted);
        CoordinatorButton(dialog,24,440,190,info);
        Btn(dialog,"PC access",224,440,124,40,() => AccessGuide(dialog));
        var done = Btn(dialog,"Done",358,440,128,40,dialog.Close);
        dialog.CancelButton = done;
        void HelpLink(string title, string url, bool support) {
            var link = Put(dialog,new LinkLabel {
                Text=title, Font=Face(10), UseMnemonic=false, TabStop=true, LinkColor=ReceiptInk,
                TextAlign=support ? ContentAlignment.MiddleRight : ContentAlignment.MiddleLeft,
                AccessibleDescription=support ? "Optional support for Luma. Opens Buy Me a Coffee in your browser."
                    : "Opens the guide on GitHub in your browser."
            },support ? 276 : 24,490,210,36);
            link.LinkClicked += (_,_) => {
                try {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute=true })?.Dispose();
                } catch (Exception) {
                    MessageBox.Show(dialog,"Windows couldn’t open your browser. You can visit this address directly:\n\n" + url,
                        "Luma",MessageBoxButtons.OK,MessageBoxIcon.Information);
                }
            };
        }
        HelpLink("Privacy & self-hosting","https://github.com/kaikoh95/luma/blob/main/docs/self-hosting.md",false);
        HelpLink("Buy Me a Coffee","https://buymeacoffee.com/kaikoh",true);
        void UpdateState() {
            registration = LinkRegistration.State();
            toggle.Visible = registration is LinkState.Enabled or LinkState.Off;
            toggle.Text = registration == LinkState.Enabled ? "Disable links" : "Enable links";
            (heading.Text, description.Text) = registration switch {
                LinkState.Enabled => ("Enabled for your Windows account", "Disable links before moving or deleting this copy of Luma."),
                LinkState.Off => ("Off", "Choose a permanent folder for Luma.exe before enabling links."),
                LinkState.Other => ("Already registered", "Another app or copy of Luma owns this link type. Its settings will stay unchanged."),
                _ => ("Unavailable", "Windows couldn’t check this link type. You can still open Luma normally.")
            };
        }
        UpdateState();
        dialog.ShowDialog(this);
    }
}
