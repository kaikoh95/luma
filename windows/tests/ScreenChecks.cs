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
    static void PowerChecks() {
        const uint continuous=0x80000000,preventIdle=0x80000003;
        var calls=new List<uint>();
        uint Set(uint flags) { calls.Add(flags); return continuous; }
        using(var declined=new ScreenPower(Set)) {}
        using(var off=new ScreenPower(Set)) {
            off.Begin(false);
            off.Begin(true); // no change after the local choice
            Check(!off.Active);
        }
        Check(calls.Count==0);
        var share=new ScreenPower(Set);
        share.Begin(true);
        share.Begin(true);
        Check(share.Active && calls.SequenceEqual([preventIdle]));
        share.Dispose();
        share.Dispose();
        share.Begin(true);
        Check(!share.Active && calls.SequenceEqual([preventIdle,continuous]));
        calls.Clear();
        using(var refused=new ScreenPower(flags=>{ calls.Add(flags); return 0; })) {
            refused.Begin(true);
            Check(!refused.Active);
        }
        Check(calls.SequenceEqual([preventIdle]));
        calls.Clear();
        using(var previous=new ScreenPower(flags=>{ calls.Add(flags); return continuous|1; }))
            previous.Begin(true);
        Check(calls.SequenceEqual([preventIdle,continuous|1]));
    }
    public static void Run() {
        PowerChecks();
        var display=new Rectangle(0,0,1920,1080);
        Check(ScreenProtocol.ScreenStatus(true,display)==0);
        Check(ScreenProtocol.ScreenStatus(false,display,true)==81);
        Check(ScreenProtocol.ScreenStatus(false,null)==81);
        Check(ScreenProtocol.ScreenStatus(true,null)==82);
        Check(ScreenProtocol.ScreenStatus(true,Rectangle.Empty,true)==82);
        Check(ScreenProtocol.ScreenStatus(true,display,true)==83);

        string prompt="""{"op":"begin","name":"Test PC","account":"Test account","agent":true,"automation":true,"until":300100}""";
        var allow=ScreenProtocol.Invite(Read(prompt),100);
        Check(allow.Agent && allow.Automation && !allow.ToString().Contains("Test"));
        // The caller cannot opt the local PC into a power request.
        Check(ScreenProtocol.Invite(Read(prompt[..^1]+",\"keepAwake\":true}"),100)==allow);
        Blocked(()=>Parse("""{"op":"keepAwake"}"""));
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
