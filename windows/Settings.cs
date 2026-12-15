namespace Luma;

sealed partial class MainWindow {
    public void OpenScreen(ScreenPage destination) {
        // Do not dismiss an open approval dialog or rebuild an in-progress pairing form.
        if (!Enabled || IsDisposed || Disposing) return;
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (destination == ScreenPage.Settings) { LinkSettings(); return; }
        if (hub == null) return;
        if (destination == ScreenPage.Clipboard && hub.Cloud) {
            status.Text = TaskRelay.NoClips;
            return;
        }
        page = destination switch {
            ScreenPage.Home => "Companion",
            ScreenPage.Goals => "Goals",
            ScreenPage.Schedules => "Schedules",
            ScreenPage.Clipboard => "Clipboard",
            ScreenPage.Notes => "Notes",
            ScreenPage.Usage => "Usage",
            ScreenPage.Accounts or ScreenPage.Pair => AccountPage,
            _ => page
        };
        selectedGoal = null;
        Draw(true);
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
                if (!info.IsDisposed) info.Text = "Use your local dashboard to manage this coordinator and invite devices.";
            } catch (Exception error) {
                if (!info.IsDisposed) info.Text = error is UserError ? error.Message : "Windows couldn’t open the coordinator. Check the extracted package.";
            } finally {
                openingCoordinator = false;
                if (!launch.IsDisposed) launch.Enabled = true;
            }
        });
    }

    void LinkSettings() {
        using var dialog = new Form {
            Text="Settings", AutoScaleMode=AutoScaleMode.None, StartPosition=FormStartPosition.CenterParent,
            ClientSize=new Size(Px(510),Px(506)), BackColor=Cloud, ForeColor=Ink,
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
        CoordinatorButton(dialog,24,440,220,info);
        var done = Btn(dialog,"Done",358,440,128,40,dialog.Close);
        dialog.CancelButton = done;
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
