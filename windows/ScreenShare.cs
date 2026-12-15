using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace Luma;

// This is a separate short-lived WinForms process, never a hidden feature of
// the paired client. Only the explicit local click below can enter sharing.
sealed class ScreenShare : Form {
    [DllImport("kernel32.dll")] static extern nint GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern uint GetFileType(nint handle);
    static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    public static void Run() {
        try {
            if (!Environment.UserInteractive || GetFileType(GetStdHandle(-10))!=3 ||
                GetFileType(GetStdHandle(-11))!=3 || !SharedWindow.LocalDesktop()) return;
            using var user=WindowsIdentity.GetCurrent();
            if(new WindowsPrincipal(user).IsInRole(WindowsBuiltInRole.Administrator)) return;
            using var mutex=new Mutex(true,@"Local\Luma.Companion.Assistance",out bool created);
            if(!created) return;
            // Never wait for a stray process with no handshake.
            var input=new BufferedStream(Console.OpenStandardInput());
            var request=Task.Run(()=>ScreenProtocol.Invite(ScreenProtocol.Read(input),Now))
                .WaitAsync(TimeSpan.FromSeconds(4)).GetAwaiter().GetResult();
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using var window=new ScreenShare(input,request);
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
    volatile SharedWindow? sharing;
    long lastCommand;
    nint banner;
    Point stopPoint;
    readonly List<SharedWindow> choices=[];
    readonly Color red=Color.FromArgb(148,32,43);
    ScreenShare(Stream input,ScreenInvitation invite) {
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
        ClientSize=new Size(550,428);
        Label Line(string text,int y,int height,float size,bool bold=false) {
            var label=new Label { Text=text,UseMnemonic=false,AutoEllipsis=true,
                Font=new Font(Font.FontFamily,size,bold?FontStyle.Bold:FontStyle.Regular),
                Bounds=new Rectangle(24,y,502,height) };
            Controls.Add(label);
            return label;
        }
        Line("Share one window?",17,40,18,true);
        Line("Device   ·   "+invite.Name,64,28,11,true);
        Line("Account   ·   "+invite.Account,93,28,11,true);
        Line("They can see the selected window’s visible area, click, scroll and type for up to five minutes. Close private content and notifications first.",130,66,10);
        var extra=Line(invite.Automation
            ? "Agent may send supported button labels to the AI provider and use those controls without a prompt for each step."
            : invite.Agent ? "The viewer can run reviewed typing, key and scroll steps. Automatic app tasks are off."
            : "Manual control only. You can stop at any time. Switching to another window ends sharing.",198,61,10,true);
        extra.ForeColor=invite.Agent?red:Color.FromArgb(8,112,103);
        windows.Bounds=new Rectangle(24,262,502,32);
        Controls.Add(windows);
        Line("Choose an open document in Notepad, Paint, WordPad or Office on your main display. No saved permission.",301,55,10);
        allow.Text="Share && allow control";
        allow.Bounds=new Rectangle(309,363,217,44);
        allow.BackColor=Color.FromArgb(8,112,103);
        allow.ForeColor=Color.White;
        allow.FlatStyle=FlatStyle.Flat;
        allow.Enabled=false;
        allow.Click+=async (_,_)=>await Approve();
        windows.SelectedIndexChanged+=(_,_)=>allow.Enabled=windows.SelectedItem is SharedWindow;
        stop.Text="Decline";
        stop.Bounds=new Rectangle(170,363,124,44);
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
                long left=Math.Min(invite.Until-Now,300000-(Environment.TickCount64-started));
                if(left<=0 || !SharedWindow.LocalDesktop()) { End();return; }
                if(sharing is not {} active) {
                    if(Environment.TickCount64-started>44000) End();
                    return;
                }
                if(!Ready(active)){ End();return; }
                status.Text=$"Sharing {active.Application}  ·  {TimeSpan.FromMilliseconds(left):m\\:ss}";
            } catch { End(); }
        };
        FormClosing+=(_,_)=>{ sharing=null; timer.Stop(); };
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
            if(!selected.Foreground || !SharedWindow.OnTop(banner,stopPoint) || !SharedWindow.LocalDesktop()) { End();return; }
            Interlocked.Exchange(ref lastCommand,Environment.TickCount64);
            sharing=selected;
            output.WriteLine("{\"ok\":true}");
        } catch { End(); }
    }
    bool Ready(SharedWindow selected) =>
        sharing==selected && Now<invite.Until && Environment.TickCount64-started<300000 &&
        Environment.TickCount64-Interlocked.Read(ref lastCommand)<12000 &&
        selected.Foreground && SharedWindow.OnTop(banner,stopPoint);

    // UI Automation calls run on this worker, never on the Stop button's
    // message loop. Failure or EOF ends the process without sending details.
    void ReadLoop() {
        try {
            for(;;){
                var command=ScreenProtocol.Parse(ScreenProtocol.Read(input),invite.Automation);
                var target=sharing;
                if(target==null || !Ready(target)) break;
                Interlocked.Exchange(ref lastCommand,Environment.TickCount64);
                var result=target.Execute(command,()=>Ready(target));
                if(!Ready(target)) break;
                output.WriteLine(JsonSerializer.Serialize(result));
            }
        } catch { /* Stop rather than retry an uncertain action. */ }
        try { BeginInvoke(End); } catch(InvalidOperationException) {}
    }
}
