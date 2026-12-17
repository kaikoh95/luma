using System.Drawing;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Luma;

// The helper accepts one small JSON object at a time on inherited pipes.
// No device destinations, app paths, commands or saved settings cross this boundary.
sealed record ScreenInvitation(string Name,string Account,bool Agent,bool Automation,long Until) {
    public override string ToString() => "Screen request";
}

readonly record struct ScreenCommand(string Op,double X=0,double Y=0,int Delta=0,
    string? Text=null,ushort Key=0,string? Scope=null,string? Signature=null,double EndX=0,double EndY=0) {
    public override string ToString() => Op;
}

static class ScreenProtocol {
    // Exit statuses are shared with hub/screen-interruption.js. Monitor
    // power alone does not say whether the native surface remains available.
    public static int ScreenStatus(bool localDesktop,Rectangle? bounds,bool captureFailed=false) =>
        !localDesktop ? 81 : bounds is not { Width: > 0, Height: > 0 } ? 82 : captureFailed ? 83 : 0;

    public static void Require(bool valid) {
        if (!valid) throw new InvalidDataException();
    }
    public static bool Plain(string text,int limit) => text.Length>0 && text.Length<=limit &&
        text.EnumerateRunes().All(r => r.Value!=0xfffd && Rune.GetUnicodeCategory(r) is not
            (System.Globalization.UnicodeCategory.Control or System.Globalization.UnicodeCategory.Format or
             System.Globalization.UnicodeCategory.Surrogate or System.Globalization.UnicodeCategory.PrivateUse or
             System.Globalization.UnicodeCategory.OtherNotAssigned or System.Globalization.UnicodeCategory.LineSeparator or
             System.Globalization.UnicodeCategory.ParagraphSeparator));

    public static JsonElement Read(Stream input) {
        Span<byte> line=stackalloc byte[8192];
        for(int i=0;i<line.Length;i++){
            int b=input.ReadByte();
            if(b<0) throw new EndOfStreamException();
            if(b!='\n'){line[i]=(byte)b;continue;}
            using var doc=JsonDocument.Parse(line[..i].ToArray(),new JsonDocumentOptions { MaxDepth=2,AllowDuplicateProperties=false });
            Require(doc.RootElement.ValueKind==JsonValueKind.Object);
            return doc.RootElement.Clone();
        }
        throw new InvalidDataException();
    }
    static string Field(JsonElement data,string key,int max=100) {
        string value=data.GetProperty(key).GetString() ?? "";
        Require(Plain(value,max));
        return value;
    }
    public static ScreenInvitation Invite(JsonElement data,long now) {
        Require(Field(data,"op")=="begin");
        string name=Field(data,"name"),account=Field(data,"account");
        Require(name.Trim().Length>0 && account.Trim().Length>0);
        var until=data.GetProperty("until").GetInt64();
        Require(until>now && until<=now+300000);
        bool agent=data.GetProperty("agent").GetBoolean();
        bool automation=data.GetProperty("automation").GetBoolean();
        Require(!automation || agent);
        return new(name,account,agent,automation,until);
    }
    public static ScreenCommand Parse(JsonElement data,bool automation) {
        var op=Field(data,"op",12);
        if(op=="frame" || automation && op=="inspect") return new(op);
        if(automation && op=="activate") {
            string Hash(string name) {
                var value=Field(data,name,64);
                Require(Regex.IsMatch(value,@"\A[a-f0-9]{64}\z"));
                return value;
            }
            return new(op,Scope:Hash("scope"),Signature:Hash("signature"));
        }
        if(op=="type") return new(op,Text:Field(data,"text",500));
        if(op=="key") {
            ushort code=Field(data,"key",12) switch {
                "return"=>13,"escape"=>27,"tab"=>9,"backspace"=>8,
                "left"=>37,"up"=>38,"right"=>39,"down"=>40,_=>throw new InvalidDataException()
            };
            return new(op,Key:code);
        }
        Require(op is "click" or "rightClick" or "doubleClick" or "move" or "drag" or "scroll");
        double x=data.GetProperty("x").GetDouble(),y=data.GetProperty("y").GetDouble();
        Require(x is >=0 and <=1 && y is >=0 and <=1);
        int delta=op=="scroll" ? data.GetProperty("dy").GetInt32() : 0;
        Require(op!="scroll" || delta is >=-1200 and <=1200 && delta!=0);
        if(op!="drag") return new(op,x,y,delta);
        double endX=data.GetProperty("endX").GetDouble(),endY=data.GetProperty("endY").GetDouble();
        Require(endX is >=0 and <=1 && endY is >=0 and <=1);
        return new(op,x,y,EndX:endX,EndY:endY);
    }
    public static Size PreviewSize(Size size) {
        Require(size.Width>0 && size.Height>0 && size.Width<=16384 && size.Height<=16384);
        double scale=Math.Min(1,1280d/Math.Max(size.Width,size.Height));
        return new(Math.Max(1,(int)(size.Width*scale)),Math.Max(1,(int)(size.Height*scale)));
    }
}
