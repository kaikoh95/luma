using System.Runtime.InteropServices;

namespace Luma;

sealed partial class MainWindow {
    bool autoMedia;
    (string Account,int? Days,string? Head,long? Revision,ClipPage Page)? older;

    const int ClipboardShortcut = 0x4c43;
    Form? quickClipboard;

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool UnregisterHotKey(IntPtr window, int id);

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        const uint altShiftNoRepeat = 0x4005;
        RegisterHotKey(Handle,ClipboardShortcut,altShiftNoRepeat,(uint)Keys.V);
    }

    protected override void OnHandleDestroyed(EventArgs e) {
        UnregisterHotKey(Handle,ClipboardShortcut);
        base.OnHandleDestroyed(e);
    }

    protected override void WndProc(ref Message message) {
        if (message.Msg==0x0312 && message.WParam.ToInt64()==ClipboardShortcut) {
            if (Enabled && hub!=null) BeginInvoke(() => OpenQuickClipboard());
            return;
        }
        base.WndProc(ref message);
    }

    void OpenQuickClipboard() {
        if (hub==null || !Enabled) return;
        if (quickClipboard is { IsDisposed:false } existing) { existing.Activate(); return; }
        if (WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
        var client=hub;
        var panel=new Form {
            Text="Clipboard history", StartPosition=FormStartPosition.CenterParent,
            Size=new Size(Px(480),Px(520)), MinimumSize=new Size(Px(370),Px(350)),
            BackColor=Cloud, ForeColor=Ink, Font=Face(10), ShowInTaskbar=false, KeyPreview=true
        };
        quickClipboard=panel;
        panel.FormClosed += (_,_) => quickClipboard=null;
        var layout=new TableLayoutPanel { Dock=DockStyle.Fill, Padding=new Padding(Px(12)), ColumnCount=1, RowCount=5 };
        foreach (var style in new[]{new RowStyle(SizeType.AutoSize),new RowStyle(SizeType.AutoSize),
            new RowStyle(SizeType.Percent,100),new RowStyle(SizeType.AutoSize),new RowStyle(SizeType.AutoSize)})
            layout.RowStyles.Add(style);
        panel.Controls.Add(layout);
        var search=new TextBox { Dock=DockStyle.Fill, PlaceholderText="Search clipboard history", AccessibleName="Search clipboard history" };
        var filters=new FlowLayoutPanel { Dock=DockStyle.Fill, AutoSize=true };
        var list=new ListBox { Dock=DockStyle.Fill, AccessibleName="Clips", IntegralHeight=false };
        var actions=new FlowLayoutPanel { Dock=DockStyle.Fill, AutoSize=true };
        var feedback=new Label { AutoSize=true, ForeColor=Muted, LiveSetting=System.Windows.Forms.Automation.AutomationLiveSetting.Polite };
        layout.Controls.Add(search,0,0);
        layout.Controls.Add(filters,0,1);
        layout.Controls.Add(list,0,2);
        layout.Controls.Add(actions,0,3);
        layout.Controls.Add(feedback,0,4);
        string filter="all";
        Clip[] clips=[], visible=[];
        bool loading=false;
        bool Current() => ReferenceEquals(hub,client) && !panel.IsDisposed && !panel.Disposing;
        void DrawClips() {
            var term=search.Text.Trim();
            visible=clips.Where(clip => (filter=="all" || (clip.Kind??"text")==filter) &&
                (string.IsNullOrEmpty(term) || (clip.Name ?? clip.Text).Contains(term,StringComparison.OrdinalIgnoreCase))).ToArray();
            list.Items.Clear();
            foreach (var clip in visible) {
                var label=(clip.Name??clip.Text).ReplaceLineEndings(" ");
                if (label.Length>110) label=label[..110]+"…";
                list.Items.Add(label);
            }
            if (visible.Length>0) list.SelectedIndex=0;
            if (!loading && clips.Length>0) feedback.Text=visible.Length==0 ? "No matching clips." : "";
        }
        foreach (var (kind,label) in new[]{("all","All"),("text","Text"),("image","Images"),("audio","Audio"),("video","Video"),("file","Files")}) {
            var choice=new RadioButton { Text=label, Appearance=Appearance.Button, AutoSize=true, Checked=kind=="all" };
            choice.CheckedChanged += (_,_) => { if(choice.Checked) { filter=kind; DrawClips(); } };
            filters.Controls.Add(choice);
        }
        Clip? Selection() => list.SelectedIndex>=0 && list.SelectedIndex<visible.Length ? visible[list.SelectedIndex] : null;
        async Task RefreshClips() {
            var snapshot=await client.State(reportResources:false);
            if (snapshot.ClipSync && client.Cloud) snapshot=await client.LoadCloudClips(snapshot,null);
            if (!Current()) return;
            clips=snapshot.ClipSync ? snapshot.Clips : [];
            feedback.Text=!snapshot.ClipSync ? "Shared clipboard is off." : clips.Length==0 ? "No shared clips yet." : "";
        }
        async Task UseClip(string operation) {
            if (loading || !Current() || Selection() is not {} chosen) return;
            loading=true;
            feedback.Text="Checking clip…";
            try {
                await RefreshClips();
                if (!Current()) return;
                var clip=clips.FirstOrDefault(c=>c.Id==chosen.Id && c==chosen);
                if (clip==null) { DrawClips(); feedback.Text="This clip is no longer available."; return; }
                if (!clip.Attachment) {
                    Clipboard.SetText(clip.Text);
                    RememberText(clip.Text);
                    feedback.Text="Copied.";
                } else if (operation=="copyImage") {
                    var bytes=await client.Download(clip);
                    if (!Current()) return;
                    using var image=ClipboardFiles.Decode(bytes);
                    Clipboard.SetImage(image);
                    RememberMedia(bytes);
                    feedback.Text="Image copied.";
                } else {
                    await Retrieve(clip,operation);
                    if (Current()) feedback.Text=status.Text;
                }
            } catch (Exception error) {
                if (Current()) feedback.Text=Summary(error);
            } finally { loading=false; }
        }
        var copy=new Button { Text="Copy", AutoSize=true };
        var preview=new Button { Text="Preview image", AutoSize=true };
        var save=new Button { Text="Save…", AutoSize=true };
        var full=new Button { Text="Open full Clipboard", AutoSize=true };
        actions.Controls.AddRange([copy,preview,save,full]);
        copy.Click += async (_,_) => await UseClip(Selection()?.Kind=="image" ? "copyImage" : "copy");
        preview.Click += async (_,_) => await UseClip("image");
        save.Click += async (_,_) => await UseClip("save");
        full.Click += (_,_) => { panel.Close(); OpenScreen(ScreenPage.Clipboard); };
        void UpdateActions() {
            var clip=Selection();
            copy.Enabled=clip!=null;
            preview.Visible=clip?.Kind=="image";
            save.Visible=clip?.Attachment==true;
        }
        list.SelectedIndexChanged += (_,_) => UpdateActions();
        search.TextChanged += (_,_) => { DrawClips(); UpdateActions(); };
        panel.KeyDown += (_,e) => {
            if(e.KeyCode==Keys.Escape) { e.SuppressKeyPress=true; panel.Close(); }
            else if(e.KeyCode==Keys.Down && search.Focused && list.Items.Count>0) {
                e.SuppressKeyPress=true;
                list.Focus();
            } else if(e.KeyCode==Keys.Enter && (search.Focused || list.Focused) && copy.Enabled) {
                e.SuppressKeyPress=true;
                copy.PerformClick();
            }
        };
        panel.Shown += async (_,_) => {
            UpdateActions();
            search.Focus();
            feedback.Text="Loading clipboard history…";
            loading=true;
            try { await RefreshClips(); if (Current()) { DrawClips(); UpdateActions(); } }
            catch (Exception error) { if (Current()) feedback.Text=Summary(error); }
            finally { loading=false; }
        };
        panel.Show(this);
        panel.Activate();
    }

    void StopMonitor() {
        monitor.Stop();
        auto=false;
        autoMedia=false;
        older=null;
        copies.Reset(0);
    }

    void SyncMonitor() {
        if (hub == null || state?.ClipSync != true) {
            StopMonitor();
            clipDraft="";
            return;
        }
        if (older is {} history && (history.Account != state.Account?.Id || history.Head != state.ClipCursor ||
            history.Days != state.ClipRetentionDays || history.Revision != state.ClipRevision)) older=null;
        var capture=hub.CaptureFor(state);
        bool text=capture?.Text==true, media=capture?.Media==true;
        bool reset=!monitor.Enabled || auto!=text || autoMedia!=media;
        auto=text;
        autoMedia=media;
        if ((!text && !media) || !connected) { monitor.Stop(); return; }
        if (!reset) return;
        // Ignore anything copied before pairing, opening Luma, changing the
        // filters, or coming back online. This reads the counter only.
        copies.Reset(Desktop.GetClipboardSequenceNumber());
        monitor.Start();
    }

    void ToggleAuto(bool media) {
        if (busy || hub==null || state==null) return;
        bool enabled = media ? autoMedia : auto;
        string warning = media ?
            "Share new images and eligible files with your account whenever Luma runs?\n\nThis includes screenshots and single media files or PDFs copied in File Explorer from common personal folders. Stop sharing before copying private material." :
            "Share new text with your account whenever Luma runs? Filters may miss private data. Pause sharing before copying sensitive information.";
        busy=true;
        try {
            if (!enabled && !Confirm(warning)) return;
            hub.SetCapture(state,media ? auto : !auto,media ? !autoMedia : autoMedia,SaveSession);
            status.Text = enabled ? "Automatic sharing stopped for this type." : "New copies of this type will be shared.";
        } catch (Exception error) { status.Text=Summary(error); }
        finally { busy=false; }
        SyncMonitor();
        Draw(true);
    }

    void RememberText(string text) {
        copies.Reset(Desktop.GetClipboardSequenceNumber());
        if (monitor.Enabled && auto) copies.NewText(text,Environment.TickCount64);
    }

    void RememberMedia(byte[] bytes) {
        copies.Reset(Desktop.GetClipboardSequenceNumber());
        if (monitor.Enabled && autoMedia) copies.NewMedia(bytes,Environment.TickCount64);
    }

    void Locked(uint sequence) {
        if (!copies.Locked(sequence)) status.Text="Clipboard still busy. Copy again to share.";
    }

    async Task ObserveCopy() {
        if (busy || !connected || !monitor.Enabled || hub == null || state==null ||
            hub.CaptureFor(state)==null || (!auto && !autoMedia)) return;
        uint current=Desktop.GetClipboardSequenceNumber();
        if (!copies.Begin(current)) return;
        try {
            if (!Desktop.CaptureAllowed(automatic:true)) return;
            if (Clipboard.ContainsFileDropList() || Clipboard.ContainsImage()) {
                if (autoMedia) await ShareCopy(true,current);
                return;
            }
            if (!auto) return;
            var text=Desktop.CopyCandidate();
            if (text!=null && Desktop.GetClipboardSequenceNumber()==current && copies.NewText(text,Environment.TickCount64))
                await Run(async () => { await hub.Share(text); });
        } catch (ExternalException) { Locked(current); }
        catch (Exception error) when (error is not OutOfMemoryException) {
            status.Text="Couldn’t verify this copy. It was skipped.";
        }
    }

    async Task ShareCopy(bool automatic,uint sequence) {
        await Run(async () => {
            Attachment file;
            try {
                if (hub!.Cloud && (Clipboard.ContainsFileDropList() || Clipboard.ContainsImage())) {
                    if (!automatic) throw new UserError(TaskRelay.DirectUpload);
                    return;
                }
                if (Clipboard.ContainsFileDropList()) {
                    var paths=Clipboard.GetFileDropList();
                    if (paths.Count!=1 || paths[0] is not string path) {
                        if (automatic) return;
                        throw new UserError("Copy one regular file at a time.");
                    }
                    if (automatic) {
                        if (!ClipboardFiles.AutoCandidate(path)) return;
                    } else if (!Confirm($"Share this file with your account?\n\n{path}")) return;
                    if (Desktop.GetClipboardSequenceNumber()!=sequence) return;
                    file=await ClipboardFiles.Read(path);
                } else if (Clipboard.ContainsImage()) {
                    file=ClipboardFiles.ImageOnClipboard(sequence);
                    if (!automatic && !ReviewImage(file.Bytes,"Share image")) return;
                } else {
                    if (automatic) return;
                    var text=Desktop.CaptureAllowed() ? Desktop.CopyCandidate() : null;
                    if (text==null)
                        throw new UserError("Use the text field, copy an image or copy one file in Explorer.");
                    if (!Confirm("Share this clipboard text with your account?\n\n"+text[..Math.Min(text.Length,260)])) return;
                    if (Desktop.GetClipboardSequenceNumber()!=sequence) return;
                    await hub!.Share(text);
                    status.Text="Text shared.";
                    return;
                }
            } catch (ExternalException) when (automatic) { Locked(sequence); return; }
            if (sequence==Desktop.GetClipboardSequenceNumber() &&
                (!automatic || copies.NewMedia(file.Bytes,Environment.TickCount64))) await Upload(file);
        });
    }

    async Task ChooseFile() {
        await Run(async () => {
            using var picker = new OpenFileDialog {
                Title="Share a file with your account", CheckFileExists=true,Multiselect=false,
                DereferenceLinks=false,RestoreDirectory=true,Filter="All files|*.*|Images|*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp|Audio and video|*.mp4;*.mov;*.webm;*.wav;*.mp3;*.m4a"
            };
            if (picker.ShowDialog(this)!=DialogResult.OK) return;
            var file=await ClipboardFiles.Read(picker.FileName);
            if (Confirm($"Share {file.Name} ({ClipboardFiles.DisplaySize(file.Bytes.Length)}) with your account?"))
                await Upload(file);
        });
    }

    async Task Upload(Attachment file) {
        status.Text="Sharing "+file.Name+"…";
        var result=await hub!.Upload(file);
        status.Text="Shared "+result.Name+" with your account.";
    }

    bool ReviewImage(byte[] bytes,string button) {
        using var image=ClipboardFiles.Decode(bytes);
        using var preview=new Form {
            Text="Luma image",StartPosition=FormStartPosition.CenterParent,FormBorderStyle=FormBorderStyle.FixedDialog,
            MinimizeBox=false,MaximizeBox=false,ClientSize=new Size(Px(588),Px(514)),
            BackColor=Cloud,Font=Font,Icon=Icon
        };
        Put(preview,new PictureBox { Image=image,SizeMode=PictureBoxSizeMode.Zoom,BackColor=Color.White },18,18,552,408);
        LabelFor(preview,$"{image.Width} × {image.Height}   ·   {ClipboardFiles.DisplaySize(bytes.Length)}",18,449,248,42,10,false,Muted);
        preview.CancelButton=Btn(preview,"Cancel",274,449,124,42,()=>preview.DialogResult=DialogResult.Cancel);
        Btn(preview,button,408,449,162,42,()=>preview.DialogResult=DialogResult.OK,true);
        if (preview.ShowDialog(this)!=DialogResult.OK) return false;
        if (button=="Copy image") {
            Clipboard.SetImage(image);
            RememberMedia(bytes);
        }
        return true;
    }

    async Task Retrieve(Clip clip,string operation) {
        await Run(async () => {
            string? destination = null;
            if (operation=="save") {
                using var dialog=new SaveFileDialog {
                    Title="Save a copy",FileName=clip.BaseName,CheckPathExists=true,
                    RestoreDirectory=true,AddExtension=false,OverwritePrompt=false
                };
                if (dialog.ShowDialog(this)!=DialogResult.OK) return;
                destination=dialog.FileName;
                if (File.Exists(destination)) throw new UserError("Choose a new filename to avoid replacing an existing file.");
            }
            status.Text="Downloading…";
            byte[] bytes=await hub!.Download(clip);
            if (operation=="image") {
                status.Text=ReviewImage(bytes,"Copy image") ? "Image copied. Paste it in another app." : "Preview closed.";
            } else if (destination!=null) {
                await ClipboardFiles.Write(destination,bytes);
                status.Text="Saved a local copy.";
            } else {
                await ClipboardFiles.CopyFile(clip.BaseName,bytes);
                RememberMedia(bytes);
                status.Text="File copied. Paste in Explorer to keep a copy.";
            }
        });
    }

    void CopyText(string value) {
        try {
            Clipboard.SetText(value);
            RememberText(value);
            status.Text = "Copied to this PC.";
        } catch { status.Text = "Clipboard unavailable. Please try again."; }
    }

    void HistoryOptions(Control panel,int width,Snapshot snapshot) {
        LabelFor(panel,"Keep history for",18,261,132,38,10,true);
        if (snapshot.ClipRetentionDays is int days && ClipHistory.Choices.Contains(days)) {
            var choices=Put(panel,new ComboBox { DropDownStyle=ComboBoxStyle.DropDownList,
                AccessibleName="Keep clipboard history for all devices in this account" },150,269,130,32);
            choices.Items.AddRange(ClipHistory.Choices.Select(ClipHistory.Duration).ToArray());
            int selected=Array.IndexOf(ClipHistory.Choices,days);
            choices.SelectedIndex=selected;
            choices.SelectionChangeCommitted+=async (_,_)=>{
                var index=choices.SelectedIndex;
                choices.SelectedIndex=selected;
                if (index<0 || selected==index || busy || hub==null) return;
                int next=ClipHistory.Choices[index];
                await Run(async ()=>{
                    if (ClipHistory.Shorter(days,next) &&
                        !Confirm($"Keep history for only {next} days?\n\nOlder entries may be deleted now for everyone in this account. This cannot be undone.")) return;
                    await hub.Retention(snapshot,next);
                    older=null;
                    status.Text="Updated clipboard history for this account.";
                });
            };
            LabelFor(panel,"Applies to your whole account",293,261,width-310,38,9,false,Muted);
        } else {
            LabelFor(panel,"Set by this coordinator",150,261,width-170,38,10,false,Muted);
        }
        var cursor=older?.Page.ClipCursor ?? (older==null ? snapshot.ClipCursor : null);
        var clips=older?.Page.Clips ?? snapshot.Clips;
        var heading=hub!.Cloud && !snapshot.ClipsLoaded ? "Checking history…" :
            (older==null ? "Most recent" : "Earlier copies")+$"   ·   {clips.Length}";
        LabelFor(panel,heading,18,311,width-254,38,10,true);
        if (older!=null)
            Btn(panel,"Latest",width-222,311,94,36,()=>{ older=null; Draw(true); });
        if (ClipHistory.Cursor(cursor))
            Btn(panel,"Older →",width-119,311,100,36,async ()=>{
                if (hub==null || snapshot.Account==null || busy) return;
                await Run(async ()=>{
                    var history=await hub.OlderClips(snapshot,cursor!);
                    if (page!="Clipboard") return;
                    older=(snapshot.Account.Id,snapshot.ClipRetentionDays,snapshot.ClipCursor,snapshot.ClipRevision,history);
                    status.Text=history.Clips.Length==0 ? "No older copies remain." : "Showing earlier clipboard history.";
                });
                if (page=="Clipboard" && hub!=null) Draw(true);
            });
    }

    void RenderClipboard(int width) {
        bool cloud=hub!.Cloud;
        if (cloud && state?.ClipSyncV1!=true) {
            LabelFor(Card(width,104),TaskRelay.NoClips,20,18,width-40,68,11,true);
            return;
        }
        bool enabled = state!.ClipSync;
        var prefs = Card(width,enabled ? 365 : 152);
        LabelFor(prefs,"Clipboard  ·  " + (state.Account?.Name ?? "My account"),20,14,width-40,30,13,true);
        var sharing=auto && autoMedia ? "new text and media" : auto ? "new text" : "new media";
        var hint=LabelFor(prefs,!enabled ? "Sync is off on this PC. Enable it to see your account’s history and share items manually." :
            auto || autoMedia ? $"Luma shares {sharing} from your active clipboard with your account, including copies Windows syncs from other devices. " +
                "Luma reads Windows history items only when you copy them. Stop automatic sharing before copying sensitive items." :
            "Automatic sharing is off. Use the buttons below to share an item or turn on automatic sharing.",
            20,46,width-40,43,10,false,Muted);
        Btn(prefs,enabled ? "Disable sync" : "Enable sync",18,99,144,38,async () => {
            if (busy) return;
            await Run(async () => {
                if (enabled) {
                    StopMonitor();
                    try { hub!.SetCapture(state,false,false,SaveSession); }
                    finally { Draw(true); }
                }
                await hub!.Sync(!enabled);
                status.Text = enabled ? "Sharing off. Existing items remain on the coordinator." : "Sync enabled. Choose what to share.";
            });
        },!enabled);
        if (!enabled) return;
        Btn(prefs,auto ? "Stop auto-text" : "Auto-text…",174,99,150,38,()=>ToggleAuto(false));
        if (cloud) LabelFor(prefs,"Encrypted tasks",336,99,width-355,38,10,true,Teal);
        else Btn(prefs,autoMedia ? "Stop auto-media" : "Auto-media…",336,99,161,38,()=>ToggleAuto(true));
        var field = Put(prefs,new TextBox { Name="ClipDraft", Text=clipDraft, MaxLength=1800, PlaceholderText="Paste or type text to share", AccessibleName="Shared text" },
            18,164,width-168,32);
        field.TextChanged += (_,_) => clipDraft=field.Text;
        Btn(prefs,"Share",width-133,158,115,38,async () => {
            var value = field.Text;
            if (string.IsNullOrWhiteSpace(value)) return;
            await Run(async () => {
                await hub!.Share(value);
                status.Text = "Shared with opted-in devices in your account.";
                field.Clear();
            });
        },true);
        Btn(prefs,cloud?"Share copied text…":"From clipboard…",18,216,162,40,async ()=>await ShareCopy(false,Desktop.GetClipboardSequenceNumber()));
        if (cloud) LabelFor(prefs,"Download shared files here. Upload images and files over direct Wi-Fi or Tailscale.",195,209,width-212,53,9,false,Muted);
        else {
            Btn(prefs,"Choose file…",190,216,138,40,async ()=>await ChooseFile());
            LabelFor(prefs,"32 MiB per file\n256 MiB per account",342,211,width-358,52,9,false,Muted);
        }
        HistoryOptions(prefs,width,state);
        // Let the full privacy notice wrap above the controls at any DPI.
        int extra=hint.GetPreferredSize(new Size(hint.Width,0)).Height-hint.Height;
        if (extra>0) {
            prefs.Height+=extra;
            foreach (Control item in prefs.Controls)
                if (item.Top>hint.Top) item.Top+=extra;
            hint.Height+=extra;
        }
        foreach (var clip in older?.Page.Clips ?? state.Clips) {
            var card = Card(width,clip.Attachment ? 148 : 122);
            LabelFor(card,$"{DeviceName(clip.From)}  ·  {clip.CreatedAt.LocalDateTime:g}",18,9,width-218,28,9,false,Muted);
            Btn(card,"Delete",width-104,11,86,32,async () => {
                if (Confirm("Remove this entry from your account’s clipboard history?"))
                    await Run(async () => {
                        await hub!.Remove(clip.Id);
                        if (older!=null) { older=null; Draw(true); }
                    });
            });
            if (!clip.Attachment) {
                Btn(card,"Copy",width-192,11,76,32,() => CopyText(clip.Text));
                TextBody(card,clip.Text,width);
                continue;
            }
            LabelFor(card,clip.Name ?? clip.Text,18,45,width-176,34,11,true);
            LabelFor(card,$"{clip.Kind?.ToUpperInvariant()}  ·  {ClipboardFiles.DisplaySize(clip.Size)}",
                width-162,47,142,28,9,true,Teal).TextAlign=ContentAlignment.MiddleRight;
            int x = 18;
            if (clip.Mime is "image/png" or "image/jpeg" or "image/bmp") {
                Btn(card,"Preview image",x,91,138,38,async ()=>await Retrieve(clip,"image"),true);
                x+=150;
            }
            Btn(card,"Copy file",x,91,112,38,async ()=>await Retrieve(clip,"copy"));
            Btn(card,"Save…",x+124,91,106,38,async ()=>await Retrieve(clip,"save"));
        }
    }
}
