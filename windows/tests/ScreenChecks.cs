using System.Drawing;
using System.Text;
using System.Text.Json;
using Luma;

// Exercise the exact UTF-8 pipe parser without loading WinForms or calling
// screen, accessibility, process, or input APIs.
static class ScreenChecks {
    static void Check(bool ok) {
        if(!ok) throw new Exception("Unexpected screen protocol result.");
    }
    static JsonElement Read(string data) {
        using var input=new MemoryStream(Encoding.UTF8.GetBytes(data+"\n"));
        return ScreenProtocol.Read(input);
    }
    static ScreenCommand Parse(string data,bool automation=false)=>ScreenProtocol.Parse(Read(data),automation);
    static void Blocked(Action action) {
        try {action();}
        catch(Exception e) when(e is InvalidDataException or JsonException or KeyNotFoundException or FormatException) {return;}
        throw new Exception("An invalid screen command was accepted.");
    }
    public static void Run() {
        string prompt="""{"op":"begin","name":"Test PC","account":"Test account","agent":true,"automation":true,"until":300100}""";
        var allow=ScreenProtocol.Invite(Read(prompt),100);
        Check(allow.Agent && allow.Automation && !allow.ToString().Contains("Test"));
        Blocked(()=>ScreenProtocol.Invite(Read(prompt),300100));
        Blocked(()=>ScreenProtocol.Invite(Read(prompt),0));
        Blocked(()=>ScreenProtocol.Invite(Read(prompt.Replace("true","false").Replace("\"automation\":false","\"automation\":true")),100));
        Check(Parse("""{"op":"frame"}""").Op=="frame");
        Check(Parse("""{"op":"scroll","x":0,"y":1,"dy":-1200}""").Delta==-1200);
        Check(Parse("""{"op":"key","key":"tab"}""").Key==9);
        var text=Parse("""{"op":"type","text":"Synthetic 🌱"}""");
        Check(text.Text=="Synthetic 🌱" && text.ToString()=="type");
        string signature=new('a',64);
        string activation=JsonSerializer.Serialize(new {op="activate",scope=signature,signature});
        Check(Parse(activation,true).Scope==signature);
        Blocked(()=>Parse(activation));
        Blocked(()=>Parse(activation.Replace(signature,"x"),true));
        Blocked(()=>Parse("""{"op":"inspect"}"""));
        Check(Parse("""{"op":"inspect"}""",true).Op=="inspect");
        foreach(string data in new[] {
            """{"op":"frame","op":"click"}""","""{"op":"key","key":"invalid"}""",
            """{"op":"click","x":1.2,"y":0}""","""{"op":"scroll","x":0,"y":0,"dy":0}""",
            """{"op":"scroll","x":0,"y":0,"dy":1201}""","""{"op":"type","text":"one\ntwo"}""",
            """{"op":"type","text":"one\u202etwo"}""","""{"op":"unknown"}""",
            JsonSerializer.Serialize(new {op="type",text=new string('x',501)}),new string('x',8193)
        }) Blocked(()=>Parse(data,true));
        Check(ScreenProtocol.PreviewSize(new Size(3840,2160))==new Size(1280,720) &&
            ScreenProtocol.PreviewSize(new Size(600,450))==new Size(600,450) &&
            ScreenProtocol.PreviewSize(new Size(1080,1920))==new Size(720,1280));
        Blocked(()=>ScreenProtocol.PreviewSize(Size.Empty));
        Console.WriteLine("Windows sharing · consent expiry, input limits, separate app-task access and image bounds passed.");
    }
}
