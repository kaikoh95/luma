using System.Diagnostics;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Windows.Automation;
using Microsoft.Win32.SafeHandles;
using static Luma.ScreenProtocol;

namespace Luma;

// A local selection binds an ordinary document window, its process and the
// original desktop. The remote party can neither enumerate nor switch apps.
sealed partial class SharedWindow : IDisposable {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left,Top,Right,Bottom; }
    delegate bool EachWindow(nint window,nint context);
    [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow visit,nint context);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(nint window);
    [DllImport("user32.dll")] static extern bool IsIconic(nint window);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint window);
    [DllImport("user32.dll")] static extern nint GetWindow(nint window,int command);
    [DllImport("user32.dll")] static extern nint GetAncestor(nint window,int mode);
    [DllImport("user32.dll")] static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint window,out int id);
    [DllImport("user32.dll")] static extern bool GetClientRect(nint window,out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(nint window,ref Point point);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(nint window,StringBuilder title,int count);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(nint window,StringBuilder name,int count);
    [DllImport("user32.dll")] static extern nint OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(nint desk,int index,StringBuilder data,int length,out int needed);
    [DllImport("user32.dll")] static extern bool CloseDesktop(nint desk);
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(nint process,int access,out SafeAccessTokenHandle token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(SafeAccessTokenHandle token,int kind,out int value,int length,out int needed);

    static readonly int session=Process.GetCurrentProcess().SessionId;
    public static bool LocalDesktop(bool captureFailed=false) {
        bool local=ConsoleDesktop();
        int code=ScreenStatus(local,local?Screen.PrimaryScreen?.Bounds:null,captureFailed);
        if(code==0) return true;
        Environment.ExitCode=code;
        return false;
    }
    static bool ConsoleDesktop() {
        if(session==0 || WTSGetActiveConsoleSessionId()!=session) return false;
        nint desk=OpenInputDesktop(0,false,1); // DESKTOP_READOBJECTS only
        if(desk==0) return false;
        try {
            var name=new StringBuilder(128);
            return GetUserObjectInformation(desk,2,name,name.Capacity*2,out _) &&
                name.ToString().Equals("Default",StringComparison.OrdinalIgnoreCase);
        } finally { CloseDesktop(desk); }
    }
    public static bool OnTop(nint window,Point point) => window!=0 &&
        GetAncestor(WindowFromPoint(point),2)==window && IsWindowVisible(window) && !IsIconic(window);

    readonly nint window;
    readonly Process process;
    readonly string title;
    readonly string scope;
    readonly uint thread;
    Rectangle lastFrame;
    long frameAt;
    public string Application {get;}
    SharedWindow(nint handle,Process process,uint thread,string app,string title) {
        this.window=handle;
        this.process=process;
        this.thread=thread;
        Application=app;
        this.title=title;
        // An opaque scope lasts only for this one locally selected window.
        scope=Hash(Convert.ToHexString(RandomNumberGenerator.GetBytes(32))+"|"+process.Id+"|"+handle);
    }
    static string Hash(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    public override string ToString()=>Application+"  ·  "+title;
    public void Dispose()=>process.Dispose();
    static bool Ordinary(nint window)=>IsWindowVisible(window) && IsWindowEnabled(window) &&
        !IsIconic(window) && GetWindow(window,4)==0; // no owned windows or pop-up dialogs
    static bool SameUser(Process p) {
        if(p.SessionId!=session || !OpenProcessToken(p.Handle,8,out var token)) return false;
        using(token)
        using(var app=new WindowsIdentity(token.DangerousGetHandle()))
        using(var owner=WindowsIdentity.GetCurrent())
            return owner.User!=null && owner.User==app.User &&
                GetTokenInformation(token,20,out int elevated,sizeof(int),out _) && elevated==0;
    }
    static string? DocumentApp(nint window,Process p) {
        var name=new StringBuilder(128);
        if(GetClassName(window,name,name.Capacity)==0) return null;
        string? app=(p.ProcessName.ToLowerInvariant(),name.ToString()) switch {
            ("notepad","Notepad")=>"Notepad", ("mspaint","MSPaintApp")=>"Paint",
            ("wordpad","WordPadClass")=>"WordPad", ("winword","OpusApp")=>"Word",
            ("excel","XLMAIN")=>"Excel", ("powerpnt","PPTFrameClass")=>"PowerPoint",
            _=>null
        };
        if(app==null || p.MainModule?.FileName is not string file || !SameUser(p)) return null;
        foreach(var location in new[]{Environment.SpecialFolder.System,Environment.SpecialFolder.SystemX86,
            Environment.SpecialFolder.ProgramFiles,Environment.SpecialFolder.ProgramFilesX86}) {
            var root=Environment.GetFolderPath(location);
            if(root.Length>0 && file.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)) return app;
        }
        return null;
    }
    static Rectangle Area(nint window) {
        var start=new Point();
        Require(GetClientRect(window,out var client) && ClientToScreen(window,ref start));
        var primary=Screen.PrimaryScreen!.Bounds;
        var region=Rectangle.Intersect(primary,new Rectangle(start,new Size(client.Right,client.Bottom)));
        Require(region.Width>=120 && region.Height>=80 && (long)region.Width*region.Height<=36000000);
        return region;
    }
    public static List<SharedWindow> OpenWindows() {
        List<SharedWindow> list=[];
        EnumWindows((window,_)=>{
            Process? process=null;
            try {
                if(!Ordinary(window)) return true;
                var thread=GetWindowThreadProcessId(window,out int id);
                if(thread==0 || id==Environment.ProcessId) return true;
                process=Process.GetProcessById(id);
                string? app=DocumentApp(window,process);
                if(app==null) return true;
                var title=new StringBuilder(121);
                if(GetWindowText(window,title,title.Capacity)==0 || !Plain(title.ToString(),120)) return true;
                Area(window);
                list.Add(new(window,process,thread,app,title.ToString()));
                process=null;
            } catch { /* Unsupported or disappeared windows are not offered. */ }
            finally { process?.Dispose(); }
            return list.Count<32;
        },0);
        return list;
    }
    bool Original => !process.HasExited && Ordinary(window) &&
        GetWindowThreadProcessId(window,out int id)==thread && process.Id==id;
    public bool Activate()=>Original && SetForegroundWindow(window);
    public bool Foreground=>window==GetForegroundWindow() && Original;

    // Query only security and focus properties. Never read field contents.
    void Safe(AutomationElement element) {
        Require(element.Current.ProcessId==process.Id && element.Current.IsEnabled &&
            !element.Current.IsOffscreen &&
            element.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty,true) is false);
    }
    void Guard(Func<bool> ready,Rectangle area,bool typing=false) {
        Require(LocalDesktop() && ready());
        var focus=AutomationElement.FocusedElement;
        Safe(focus);
        if(typing) Require(focus.Current.ControlType==ControlType.Edit || focus.Current.ControlType==ControlType.Document);
        Require(area==Area(window) && ready());
    }
    public object Execute(ScreenCommand command,Func<bool> ready) {
        var area=Area(window);
        Guard(ready,area);
        if(command.Op=="frame") {
            object result;
            try { result=Frame(area); }
            catch {
                LocalDesktop(captureFailed:true);
                throw;
            }
            Guard(ready,area);
            lastFrame=area;
            frameAt=Environment.TickCount64;
            return result;
        }
        if(command.Op=="inspect") {
            var result=Inspect(area);
            Guard(ready,area);
            return result;
        }
        Require(command.Op=="activate" || frameAt>0 && area==lastFrame && Environment.TickCount64-frameAt<6000);
        Input(command,area,ready);
        return new {ok=true};
    }
    static object Frame(Rectangle area) {
        var size=PreviewSize(area.Size);
        using var image=new Bitmap(area.Width,area.Height,PixelFormat.Format24bppRgb);
        using(var capture=Graphics.FromImage(image)) capture.CopyFromScreen(area.Location,Point.Empty,area.Size);
        var codec=ImageCodecInfo.GetImageEncoders().First(c=>c.FormatID==ImageFormat.Jpeg.Guid);
        for(int attempt=0;attempt<3;attempt++) {
            using var small=new Bitmap(size.Width,size.Height,PixelFormat.Format24bppRgb);
            using(var graphics=Graphics.FromImage(small)) {
                graphics.InterpolationMode=InterpolationMode.HighQualityBilinear;
                graphics.DrawImage(image,new Rectangle(Point.Empty,size));
            }
            using var options=new EncoderParameters(1);
            options.Param[0]=new EncoderParameter(System.Drawing.Imaging.Encoder.Quality,75L-attempt*12);
            using var data=new MemoryStream();
            small.Save(data,codec,options);
            // 396,000 bytes become 528,000 base64 characters plus the data URL prefix.
            if(data.Length<=396000) return new {ok=true,width=size.Width,height=size.Height,
                image="data:image/jpeg;base64,"+Convert.ToBase64String(data.GetBuffer(),0,(int)data.Length)};
            size=new Size(size.Width*3/4,size.Height*3/4);
        }
        throw new InvalidDataException();
    }
}
