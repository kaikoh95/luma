using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using static Luma.ScreenProtocol;

namespace Luma;

sealed partial class SharedWindow {
    // Native x64 INPUT. Only pointer events, literal Unicode and the small
    // navigation-key set from ScreenProtocol are representable on the wire.
    [StructLayout(LayoutKind.Explicit,Size=40)]
    struct InputEvent {
        [FieldOffset(0)] public uint Type;
        [FieldOffset(8)] public int X;
        [FieldOffset(12)] public int Y;
        [FieldOffset(16)] public int Wheel;
        [FieldOffset(20)] public uint MouseFlags;
        [FieldOffset(8)] public ushort Key;
        [FieldOffset(10)] public ushort Character;
        [FieldOffset(12)] public uint KeyFlags;
    }
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint SendInput(uint count,InputEvent[] events,int size);

    // Keep the optional Agent surface small. Only conventional formatting
    // and view commands are described. Document text, file tabs, editable
    // values, popups and free-form accessibility names are not returned.
    static readonly HashSet<string> Tools=new(StringComparer.OrdinalIgnoreCase) {
        "Home","Insert","Design","Layout","Draw","View","Review","Format",
        "Bold","Italic","Underline","Strikethrough","Word wrap","Status bar",
        "Align left","Align right","Center","Justify","Bullets","Numbering",
        "Increase font size","Decrease font size","Increase indent","Decrease indent",
        "Zoom in","Zoom out","Zoom","100%","Restore default zoom","Gridlines","Ruler",
        "Brushes","Pencil","Eraser","Fill with color","Text","Magnifier","Color picker",
        "Rectangle","Ellipse","Line","Shapes","Undo","Redo","Select all"
    };
    sealed record Item(string Label,string Role,string Signature,bool? Checked,Point Point);
    readonly HashSet<string> issued=[];
    long inspectedAt;
    static AutomationElement At(Point p)=>AutomationElement.FromPoint(new System.Windows.Point(p.X,p.Y));
    Item? Describe(AutomationElement element,Rectangle area) {
        var props=element.Current;
        var type=props.ControlType;
        string? role=type==ControlType.Button?"button":type==ControlType.TabItem?"tab":
            type==ControlType.RadioButton?"radio":type==ControlType.CheckBox?"checkbox":null;
        if(role==null || props.ProcessId!=process.Id || !props.IsEnabled || props.IsOffscreen || props.IsPassword) return null;
        string label=props.Name.Trim();
        if(!Tools.Contains(label)) return null;
        var rect=props.BoundingRectangle;
        if(rect.IsEmpty || rect.Width<10 || rect.Height<10 ||
            rect.Left<area.Left || rect.Top<area.Top || rect.Right>area.Right || rect.Bottom>area.Bottom) return null;
        var point=new Point((int)(rect.Left+rect.Width/2),(int)(rect.Top+rect.Height/2));
        if(!OnTop(window,point) || !Automation.Compare(element,At(point))) return null;
        bool? check=null;
        if(element.TryGetCurrentPattern(TogglePattern.Pattern,out var toggle)) {
            var state=((TogglePattern)toggle).Current.ToggleState;
            if(state==ToggleState.Indeterminate) return null;
            check=state==ToggleState.On;
        } else if(element.TryGetCurrentPattern(SelectionItemPattern.Pattern,out var selected)) {
            check=((SelectionItemPattern)selected).Current.IsSelected;
        } else if(role!="button") return null;
        string fingerprint=Hash($"{scope}|{string.Join('.',element.GetRuntimeId())}|{role}|{label}|{rect}|{check}");
        return new(label,role,fingerprint,check,point);
    }
    List<Item> Controls(Rectangle area) {
        var timer=Stopwatch.StartNew();
        var walker=TreeWalker.ControlViewWalker;
        var tree=new Queue<AutomationElement>();
        tree.Enqueue(AutomationElement.FromHandle(window));
        List<Item> items=[];
        int seen=0;
        while(tree.TryDequeue(out var parent) && timer.ElapsedMilliseconds<1250 && seen<200) {
            for(var e=walker.GetFirstChild(parent);e!=null;e=walker.GetNextSibling(e)) {
                if(++seen>200 || timer.ElapsedMilliseconds>=1250) break;
                if(e.Current.ProcessId!=process.Id || e.Current.IsPassword || e.Current.IsOffscreen) continue;
                var type=e.Current.ControlType;
                if(type==ControlType.Edit || type==ControlType.Document || type==ControlType.Window ||
                    type==ControlType.DataGrid || type==ControlType.List || type==ControlType.Tree) continue;
                var item=Describe(e,area);
                if(item!=null) items.Add(item);
                else tree.Enqueue(e);
            }
        }
        return items.GroupBy(c=>c.Label,StringComparer.OrdinalIgnoreCase).Where(g=>g.Count()==1)
            .Select(g=>g.Single()).Take(40).ToList();
    }
    object Inspect(Rectangle area) {
        issued.Clear();
        var items=Controls(area);
        foreach(var item in items) issued.Add(item.Signature);
        inspectedAt=Environment.TickCount64;
        var controls=items.Select(item=>{
            Dictionary<string,object> info=new() {["label"]=item.Label,["role"]=item.Role,["signature"]=item.Signature};
            if(item.Checked.HasValue) info["checked"]=item.Checked.Value;
            return info;
        }).ToArray();
        return new {ok=true,application=Application,scope,controls};
    }
    void Input(ScreenCommand command,Rectangle area,Func<bool> ready) {
        Point Position(double x,double y) => new(area.Left+(int)Math.Round(x*(area.Width-1)),
            area.Top+(int)Math.Round(y*(area.Height-1)));
        Point? pointer=null;
        Point? destination=command.Op=="drag" ? Position(command.EndX,command.EndY) : null;
        if(command.Op=="activate"){
            Require(command.Scope==scope && issued.Contains(command.Signature!) && Environment.TickCount64-inspectedAt<6000);
            var item=Controls(area).Single(c=>c.Signature==command.Signature);
            pointer=item.Point;
        } else if(command.Op is "click" or "rightClick" or "doubleClick" or "move" or "drag" or "scroll"){
            pointer=Position(command.X,command.Y);
        }
        issued.Clear();
        var typing=command.Op=="type";
        List<InputEvent> events=[];
        if(pointer is {} p) {
            Require(OnTop(window,p));
            Safe(At(p));
            var display=Screen.PrimaryScreen!.Bounds;
            InputEvent Move(Point location) => new(){X=(int)((location.X+0.5)*65536/display.Width),
                Y=(int)((location.Y+0.5)*65536/display.Height),MouseFlags=0x8001};
            events.Add(Move(p));
            if(command.Op=="scroll"){
                int ticks=Math.Sign(command.Delta)*Math.Max(1,(Math.Abs(command.Delta)+60)/120);
                events.Add(new(){Wheel=-120*ticks,MouseFlags=0x0800});
            } else if(command.Op!="move"){
                uint down=command.Op=="rightClick" ? 0x0008u : 0x0002u;
                uint up=command.Op=="rightClick" ? 0x0010u : 0x0004u;
                for(int count=0; count<(command.Op=="doubleClick" ? 2 : 1); count++){
                    events.Add(new(){MouseFlags=down});
                    if(destination is {} end) events.Add(Move(end));
                    events.Add(new(){MouseFlags=up});
                }
            }
        } else if(typing){
            foreach(char c in command.Text!) {
                events.Add(new(){Type=1,Character=c,KeyFlags=4});
                events.Add(new(){Type=1,Character=c,KeyFlags=6});
            }
        } else {
            Require(command.Op=="key" && command.Key!=0);
            uint flags=command.Key is >=37 and <=40?1u:0u;
            events.Add(new(){Type=1,Key=command.Key,KeyFlags=flags});
            events.Add(new(){Type=1,Key=command.Key,KeyFlags=flags|2});
        }
        Guard(ready,area,typing);
        if(pointer is {} point) {
            var at=At(point);
            Safe(at);
            if(command.Op=="activate") Require(Describe(at,area)?.Signature==command.Signature);
            Require(OnTop(window,point));
        }
        if(destination is {} drop) {
            Require(OnTop(window,drop));
            Safe(At(drop));
        }
        // Never combine a remote step with locally held keys or a drag.
        foreach(int key in new[]{1,2,4,16,17,18,91,92}) Require(GetAsyncKeyState(key)>=0);
        Require(ready() && LocalDesktop() && area==Area(window) && Foreground);
        var batch=events.ToArray();
        var sent=SendInput((uint)batch.Length,batch,Marshal.SizeOf<InputEvent>());
        if(sent>0 && sent<batch.Length && destination!=null) {
            // End a partially posted drag when the desktop is still accessible.
            SendInput(1,[new InputEvent {MouseFlags=0x0004}],Marshal.SizeOf<InputEvent>());
        }
        Require(sent==batch.Length);
    }
}
