using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace Luma;

// This is a separate attended WinForms process, never a hidden feature of
// the paired client. Only the explicit local click below can enter sharing.
sealed class ScreenShare : Form {
    [DllImport("kernel32.dll")] static extern nint GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern uint GetFileType(nint handle);
    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    public static void Run() {
        try {
            if (!Environment.UserInteractive || GetFileType(GetStdHandle(-10))!=3 ||
                GetFileType(GetStdHandle(-11))!=3) return;
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            if(!SharedWindow.LocalDesktop()) return;
            using var user=WindowsIdentity.GetCurrent();
            if(new WindowsPrincipal(user).IsInRole(WindowsBuiltInRole.Administrator)) return;
            using var mutex=new Mutex(true,@"Local\Luma.Companion.Assistance",out bool created);
            if(!created) return;
            // Never wait for a stray process with no handshake.
            var input=new BufferedStream(Console.OpenStandardInput());
            var request=Task.Run(()=>ScreenProtocol.Invite(ScreenProtocol.Read(input),Now))
                .WaitAsync(TimeSpan.FromSeconds(4)).GetAwaiter().GetResult();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using var power=new ScreenPower(SetThreadExecutionState);
            using var window=new ScreenShare(input,request,power);
            Application.Run(window);
        } catch { /* Invalid pipe, blocked desktop, declined or expired. Never echo input or titles. */ }
    }

    readonly Stream input;
    readonly ScreenInvitation invite;
    readonly StreamWriter output=new(Console.OpenStandardOutput(),new UTF8Encoding(false)) { AutoFlush=true,NewLine="\n" };
    readonly System.Windows.Forms.Timer timer=new() { Interval=250 };
    readonly long started=Environment.TickCount64;
    readonly Button stop=new();
    readonly Label status=new();
    readonly ComboBox windows=new() { DropDownStyle=ComboBoxStyle.DropDownList,AccessibleName="Window to share" };
    readonly Button allow=new();
    readonly CheckBox keepAwake=new();
    readonly ScreenPower power;
    volatile SharedWindow? sharing;
    long lastCommand;
    nint banner;
    Point stopPoint;
    readonly List<SharedWindow> choices=[];
    readonly Color red=Color.FromArgb(148,32,43);
    ScreenShare(Stream input,ScreenInvitation invite,ScreenPower power) {
        this.power=power;
        this.input=input;
        this.invite=invite;
        Text="Luma  ·  Screen request";
        StartPosition=FormStartPosition.CenterScreen;
        FormBorderStyle=FormBorderStyle.FixedDialog;
        TopMost=true;
        MinimizeBox=MaximizeBox=false;
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font=new Font("Segoe UI",10);
        ForeColor=Color.FromArgb(32,39,37);
        BackColor=Color.FromArgb(248,248,245);
        AutoScaleMode=AutoScaleMode.Dpi;
        AutoScaleDimensions=new SizeF(96,96);
        ClientSize=new Size(550,458);
        Label Line(string text,int y,int height,float size,bool bold=false) {
            var label=new Label { Text=text,UseMnemonic=false,AutoEllipsis=true,
                Font=new Font(Font.FontFamily,size,bold?FontStyle.Bold:FontStyle.Regular),
                Bounds=new Rectangle(24,y,502,height) };
            Controls.Add(label);
            return label;
        }
        Line("Share one window?",15,38,18,true);
        Line("Device   ·   "+invite.Name,56,25,11,true);
        Line("Account   ·   "+invite.Account,82,25,11,true);
        Line("They can see, click, scroll and type in this window. Close private content and notifications first. Either of you can stop sharing.",113,55,10);
        var extra=Line(invite.Automation
            ? "Luma can press buttons and send labels to the AI provider. The owner can also share window images for each task."
            : invite.Agent ? "The viewer can run reviewed typing, key and scroll steps. Automatic app tasks are off."
            : "Manual control only. You can stop at any time. Switching to another window ends sharing.",173,54,10,true);
        extra.ForeColor=invite.Agent?red:Color.FromArgb(8,112,103);
        windows.Bounds=new Rectangle(24,230,502,32);
        Controls.Add(windows);
        Line("Choose Notepad, Paint, WordPad or an Office document on the main display. Approval lasts for this session only.",266,42,10);
        keepAwake.Text="&Keep this PC and display awake while sharing";
        keepAwake.Bounds=new Rectangle(24,309,502,28);
        keepAwake.Checked=false;
        keepAwake.AccessibleDescription="The display may light up and use more power. Locking or sleeping ends sharing.";
        Controls.Add(keepAwake);
        Line(keepAwake.AccessibleDescription,341,42,10);
        allow.Text="Share && allow control";
        allow.Bounds=new Rectangle(309,393,217,44);
        allow.BackColor=Color.FromArgb(8,112,103);
        allow.ForeColor=Color.White;
        allow.FlatStyle=FlatStyle.Flat;
        allow.Enabled=false;
        allow.Click+=async (_,_)=>await Approve();
        windows.SelectedIndexChanged+=(_,_)=>allow.Enabled=windows.SelectedItem is SharedWindow;
        stop.Text="Decline";
        stop.Bounds=new Rectangle(170,393,124,44);
        stop.Click+=(_,_)=>End();
        CancelButton=stop;
        Controls.Add(stop);
        Controls.Add(allow);
        Shown+=(_,_)=>{
            try {
                choices.AddRange(SharedWindow.OpenWindows());
                windows.Items.AddRange(choices.ToArray());
                if(choices.Count==0) windows.Items.Add("No supported windows available");
                windows.SelectedIndex=choices.Count==0?0:-1;
                stop.Focus();
                timer.Start();
                _=Task.Run(ReadLoop);
            } catch { End(); }
        };
        timer.Tick+=(_,_)=>{
            try {
                if(!SharedWindow.LocalDesktop()) { End();return; }
                if(sharing is not {} active) {
                    if(Now>=invite.Until || Environment.TickCount64-started>44000) End();
                    return;
                }
                if(!Ready(active)) End();
            } catch { End(); }
        };
        FormClosing+=(_,_)=>{ sharing=null; timer.Stop(); power.Dispose(); };
        FormClosed+=(_,_)=>{
            timer.Dispose();
            foreach(var choice in choices) choice.Dispose();
        };
    }

    void End() {
        sharing=null;
        if(!IsDisposed) Close();
    }
    async Task Approve() {
        if(sharing!=null || windows.SelectedItem is not SharedWindow selected ||
            !allow.Focused || !ContainsFocus || ActiveForm!=this) return;
        try {
            if(!SharedWindow.LocalDesktop() || Now>=invite.Until) { End();return; }
            bool requested=keepAwake.Checked;
            int Px(int n)=>(int)(n*DeviceDpi/96f);
            foreach(Control control in Controls) if(control!=stop) control.Visible=false;
            Text="Luma  ·  Sharing with "+invite.Name;
            BackColor=red;
            ClientSize=new Size(Px(398),Px(58));
            var area=Screen.PrimaryScreen!.WorkingArea;
            Location=new Point(area.Right-Width,area.Bottom-Height);
            status.SetBounds(Px(12),Px(6),Px(232),Px(46));
            status.TextAlign=ContentAlignment.MiddleLeft;
            status.Text="Sharing "+selected.Application;
            status.ForeColor=Color.White;
            Controls.Add(status);
            stop.SetBounds(Px(250),Px(8),Px(138),Px(42));
            stop.Text="Stop sharing";
            stop.ForeColor=red;
            stop.BackColor=Color.White;
            stop.FlatStyle=FlatStyle.Flat;
            stop.Focus();
            Refresh();
            banner=Handle;
            stopPoint=stop.PointToScreen(new Point(stop.Width/2,stop.Height/2));
            if(!selected.Activate()) { End();return; }
            // Foreground activation across UI threads can complete later.
            // Never capture until Windows confirms the exact chosen window.
            for(int i=0;i<15 && !IsDisposed && !selected.Foreground;i++) await Task.Delay(40);
            if(IsDisposed) return;
            if(!SharedWindow.LocalDesktop() || Now>=invite.Until || !selected.Foreground || !SharedWindow.OnTop(banner,stopPoint)) { End();return; }
            // A local decision, bound to this approved window, never a
            // request flag. Resume here on the UI thread after activation.
            power.Begin(requested);
            status.Text="Sharing "+selected.Application+"\r\n"+
                (power.Active?"Keeping display awake":requested?"Keep awake unavailable":"Live");
            Interlocked.Exchange(ref lastCommand,Environment.TickCount64);
            sharing=selected;
            output.WriteLine("{\"ok\":true}");
        } catch { End(); }
    }
    bool Ready(SharedWindow selected) =>
        sharing==selected &&
        Environment.TickCount64-Interlocked.Read(ref lastCommand)<12000 &&
        selected.Foreground && SharedWindow.OnTop(banner,stopPoint);

    // UI Automation calls run on this worker, never on the Stop button's
    // message loop. Failure or EOF ends the process without sending details.
    void ReadLoop() {
        try {
            for(;;){
                var command=ScreenProtocol.Parse(ScreenProtocol.Read(input),invite.Automation);
                var target=sharing;
                if(target==null || !SharedWindow.LocalDesktop() || !Ready(target)) break;
                Interlocked.Exchange(ref lastCommand,Environment.TickCount64);
                var result=target.Execute(command,()=>Ready(target));
                if(!SharedWindow.LocalDesktop() || !Ready(target)) break;
                output.WriteLine(JsonSerializer.Serialize(result));
            }
        } catch { /* Stop rather than retry an uncertain action. */ }
        try { BeginInvoke(End); } catch(InvalidOperationException) {}
    }
}
