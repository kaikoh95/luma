namespace Luma;

sealed partial class MainWindow {
    const string AccountPage = "Account & sharing";
    Label identity = null!;

    static string Verb(string capability) => capability switch {
        "note" => "Save a note",
        "clipboard" => "Replace clipboard text",
        "timer" => "Start a timer",
        "open_url" => "Open an HTTPS link",
        "browse" => "Open in browser",
        "maps" => "Search maps",
        "launch" => "Open a supported app",
        "window" => "Position an app window",
        "volume" => "Set the volume",
        "shortcut" => "Run a Shortcut",
        "reminder" => "Add a reminder",
        _ => capability
    };

    static IEnumerable<(string Label, string Prompt)> Examples(Device device) {
        var caps = device.Capabilities;
        if (caps.Contains("launch"))
            yield return device.Platform == "windows" ? ("Open Notepad","Open Notepad") : ("Open Notes","Open Notes");
        if (caps.Contains("timer")) yield return ("Focus timer","Set a 25 minute timer");
        if (caps.Contains("note")) yield return ("Save a note","Note ");
        if (caps.Contains("open_url")) yield return ("Open link","Open https://");
        if (caps.Contains("maps")) yield return ("Find a place","Map ");
        if (caps.Contains("window")) yield return ("Tile left","Tile window left");
        if (caps.Contains("clipboard")) yield return ("Copy text","Copy ");
        if (caps.Contains("volume")) yield return ("Set volume","Set volume to 30%");
        if (caps.Contains("shortcut")) yield return ("Run shortcut","Run shortcut ");
        if (caps.Contains("reminder")) yield return ("Add reminder","Remind me to ");
    }

    string DirectoryStamp() {
        var current = state!;
        return current.Account?.Name + "|" + hub?.Session.AutoRunAccount + "|" + (page == AccountPage ? current.Resources?.ToString() : "") + "|" +
            string.Join('|', current.Devices.Select(d => $"{d.Id}/{d.Label}/{d.Online}/{string.Join(',', d.Capabilities)}")) +
            string.Join('|', (current.Accounts ?? []).Select(a => $"{a.Id}/{a.Name}/{a.Role}")) +
            string.Join('|', (current.Shares ?? []).Select(g => $"{g.DeviceId}/{g.AccountId}/{string.Join(',',g.Capabilities)}"));
    }

    static string TargetInfo(Device device) =>
        $"{device.Destination}  ·  {string.Join("  ·  ",device.Capabilities.Select(Verb))}";

    void ShowCapabilities() {
        if (devices.SelectedItem is not Device device) return;
        var allowed = string.Join("\n", device.Capabilities.Select(c => "   •  " + Verb(c)));
        MessageBox.Show(this, $"{device.Label}\n\nAvailable requests\n{allowed}\n\nSupported actions run automatically on your devices. Shared devices require review.",
            "Device access",MessageBoxButtons.OK,MessageBoxIcon.Information);
    }

    void RenderAccount(int width) {
        var snapshot = state!;
        var me = snapshot.Account;
        if (me == null) {
            LabelFor(Card(width,108),"Update your coordinator to use accounts and sharing.",20,15,width-40,78,12,true);
            return;
        }
        var profile = Card(width,142);
        Orb(profile,18,24,60);
        LabelFor(profile,me.Name,98,14,width-126,38,16,true);
        string role = me.Role == "owner" ? "Owner" : "Member";
        bool tail = Uri.TryCreate(hub?.Session.Endpoint,UriKind.Absolute,out var endpoint)
            && endpoint.Host.StartsWith("100.",StringComparison.Ordinal);
        LabelFor(profile,$"{role}  ·  {snapshot.ThisPC.Name}  ·  {(hub!.Cloud ? "Encrypted cloud tasks" : tail ? "Tailscale" : "Local network")}",
            98,55,width-120,28,10,false,Teal);
        LabelFor(profile,hub.Cloud ? "Encrypted clipboard supports text and downloads. Upload files on a direct connection." :
            "Manage accounts and issue invitations on the coordinator.",20,90,width-40,36,10,false,Muted);

        var resources = Card(width,120);
        LabelFor(resources,"This PC’s resources",20,10,width-40,32,13,true);
        string usage = "Waiting for the first reading…";
        if (snapshot.Resources is ResourceSample sample) {
            List<string> readings = [];
            if (sample.Cores > 0) readings.Add($"{sample.Cores} cores");
            if (sample.CpuPercent is double cpu) readings.Add($"{cpu:0.#}% CPU");
            if (sample.MemoryAvailableBytes is long ram) readings.Add($"{ram / 1073741824d:0.#} GiB RAM free");
            if (sample.DiskAvailableBytes is long disk) readings.Add($"{disk / 1073741824d:0.#} GiB disk free");
            if (readings.Count > 0) usage = string.Join("  ·  ",readings);
        }
        LabelFor(resources,usage,20,42,width-40,35,10,true,Teal);
        LabelFor(resources,hub.Cloud ? "Included with each encrypted state check, about every 8–25 seconds." :
            "Luma sends these totals to your coordinator about every 10 seconds.",20,75,width-40,36,10,false,Muted);

        var automation = Card(width,134);
        bool enabled = hub!.ReceivesApproved(snapshot);
        LabelFor(automation,"Approved notes and timers",20,10,width-180,36,13,true);
        LabelFor(automation,enabled ? "Approve & run is available for notes and timers when this PC is suggested as an alternative. Other accounts always require approval."
            : "Direct requests from your account run automatically. Turn on to allow Approve & run when Luma suggests this PC as an alternative.",
            20,48,width-40,72,10,false,Muted);
        Btn(automation,enabled ? "Turn off" : "Turn on…",width-143,14,123,38,async () => await Run(() => {
            if (!enabled || hub!.ReceivesApproved(snapshot)) {
                if (!enabled && !Confirm($"Allow approved notes and timers on this PC?\n\nDevices and linked browsers on {me.Name} can choose Approve & run to save a Luma note or start a timer here without a second prompt. This setting applies only to this pairing."))
                    return Task.CompletedTask;
                hub!.SetAutoRun(snapshot,!enabled,SaveSession);
                status.Text = enabled ? "Approve & run is off for suggested placements." : "Approved notes and timers are on for this pairing.";
            }
            return Task.CompletedTask;
        }));

        var intro = Card(width,122);
        LabelFor(intro,"Share this PC",20,14,width-40,33,14,true);
        LabelFor(intro,"Choose which actions other accounts can request. You review each shared request. Your clipboard history stays within your account.",
            20,50,width-40,60,10,false,Muted);
        var others = (snapshot.Accounts ?? []).Where(a => a.Id != me.Id).OrderBy(a=>a.Name).ToArray();
        if (others.Length == 0)
            LabelFor(Card(width,76),"Create another account on the coordinator to start sharing.",20,8,width-40,60,11,true);
        foreach (var member in others) {
            var granted = snapshot.GrantedTo(member.Id);
            bool shared = granted.Length > 0;
            var card = Card(width,shared ? 140 : 102);
            LabelFor(card,member.Name,19,12,width-277,33,12,true);
            LabelFor(card,shared ? $"{granted.Length} actions allowed" : "No access",20,46,width-267,33,10,false,shared ? Teal : Muted);
            Btn(card,shared ? "Manage" : "Share…",width-130,25,110,40,
                async () => await EditShare(member,granted),true);
            if (shared) {
                Btn(card,"Revoke",width-247,25,106,40,async () => await Revoke(member));
                LabelFor(card,string.Join("   ·   ",granted.Select(Verb)),20,77,width-40,52,10,false,Muted);
            }
        }

        var received = snapshot.Devices.Where(d => d.Shared).ToArray();
        if (received.Length == 0) return;
        LabelFor(Card(width,62),"Shared with me",20,9,width-40,42,14,true);
        foreach (var d in received) {
            var card = Card(width,110);
            LabelFor(card,d.Label,20,12,width-161,31,12,true);
            LabelFor(card,string.Join("  ·  ",d.Capabilities.Select(Verb)),20,43,width-168,57,10,false,Muted);
            Btn(card,"Select",width-130,33,110,40,() => {
                devices.SelectedItem = d;
                status.Text = TargetInfo(d);
                page = "Companion";
                Draw(true);
                input.Focus();
            });
        }
    }

    async Task Revoke(Account member) {
        if (busy) return;
        busy = true;
        bool yes;
        try { yes=Confirm($"Stop sharing this PC with {member.Name}? They will lose access to request new actions on this PC."); }
        finally { busy=false; }
        if (yes) await Run(async () => {
            await hub!.SetGrant(member.Id,[]);
            status.Text = $"Access revoked for {member.Name}.";
        });
    }

    async Task EditShare(Account member,string[] granted) {
        if (busy || state == null) return;
        var supported = Hub.Capabilities.Intersect(state.ThisPC.Capabilities).ToArray();
        int height = 246 + supported.Length*38;
        using var dialog = new Form {
            Text="Share this PC",ClientSize=new Size(Px(496),Px(height)),AutoScaleMode=AutoScaleMode.None,
            MinimizeBox=false, MaximizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog,
            StartPosition=FormStartPosition.CenterParent,Font=Font,Icon=Icon,BackColor=Cloud
        };
        LabelFor(dialog,member.Name,24,10,448,46,16,true);
        LabelFor(dialog,"Allow this account to request only the actions you select. You’ll review each request on this PC.",
            24,58,448,49,10,false,Muted);
        var rows = Put(dialog,new Surface(),20,118,456,20+supported.Length*38);
        var fields = new Dictionary<string,CheckBox>();
        int y=10;
        foreach (var capability in supported) {
            fields[capability]=Put(rows,new CheckBox {
                Text="  "+Verb(capability), UseMnemonic=false, Checked=granted.Contains(capability),
                Cursor=Cursors.Hand, Font=Face(11)
            },18,y,416,38);
            y += 38;
        }
        var info = LabelFor(dialog,"Choose one or more actions.",24,height-98,448,24,9,false,Muted);
        dialog.CancelButton = Btn(dialog,"Cancel",192,height-61,110,40,()=>dialog.DialogResult=DialogResult.Cancel);
        var save = Btn(dialog,granted.Length == 0 ? "Share this PC" : "Save access",314,height-61,160,40,
            ()=>dialog.DialogResult=DialogResult.OK,true);
        void Count() {
            int count = fields.Values.Count(c => c.Checked);
            info.Text = count == 0 ? "Select an action to share. Revoke access on the previous screen." : $"{count} of {supported.Length} actions selected";
            save.Enabled = count > 0;
        }
        foreach (var field in fields.Values) field.CheckedChanged += (_,_) => Count();
        Count();
        busy=true;
        DialogResult decision;
        try { decision=dialog.ShowDialog(this); } finally { busy=false; }
        if (decision != DialogResult.OK) return;
        var selected=fields.Where(f=>f.Value.Checked).Select(f=>f.Key).ToArray();
        if (selected.Length > 0) await Run(async () => {
            await hub!.SetGrant(member.Id,selected);
            status.Text = $"Sharing updated for {member.Name}.";
        });
    }
}
