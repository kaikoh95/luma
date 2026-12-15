namespace Luma;

sealed partial class MainWindow {
    static readonly (string Key, string Name)[] Frequencies = [
        ("once","Once"), ("daily","Daily"), ("weekdays","Weekdays"), ("weekly","Weekly"), ("interval","Every…")
    ];

    static string LocalTimestamp(string stamp) => DateTimeOffset.TryParse(stamp,out var date)
        ? date.LocalDateTime.ToString("ddd, d MMM yyyy  ·  HH:mm") : "—";

    void RenderSchedules(int width) {
        var goals = state!.Goals ?? [];
        bool canCreate = goals.Any(g=>g.Schedulable);
        var header = Card(width,140);
        Orb(header,width-107,22,82);
        LabelFor(header,canCreate ? "Set a rhythm" : "Schedule a goal",20,12,width-145,39,15,true);
        LabelFor(header,canCreate ? "Your coordinator must be running. Times below are local to this PC." :
            "Preview a routine or writing goal, then choose Schedule.",20,48,width-152,42,10,false,Muted);
        Btn(header,canCreate ? "New schedule" : "Open goals",20,93,152,36,async () => {
            if (canCreate) await ScheduleGoal(null);
            else { page="Goals"; selectedGoal=null; Draw(true); }
        },true);
        foreach (var item in state.Schedules ?? []) {
            var card = Card(width,204);
            var frequency = item.Cadence == "interval" ? $"Every {item.Minutes} min" :
                Frequencies.FirstOrDefault(f=>f.Key == item.Cadence).Name ?? item.Cadence;
            LabelFor(card,item.Name,18,10,width-152,33,13,true);
            LabelFor(card,item.Status.ToUpperInvariant(),width-134,13,112,27,9,true,item.Status=="active" ? Teal : Muted)
                .TextAlign=ContentAlignment.MiddleRight;
            LabelFor(card,$"{frequency}   ·   {item.TimeZone}",18,44,width-36,24,10,false,Muted);
            LabelFor(card,"Next   "+LocalTimestamp(item.NextAt),18,70,width-36,25,10,true);
            LabelFor(card,string.IsNullOrEmpty(item.LastAt) ? "No runs yet" :
                $"Last   {LocalTimestamp(item.LastAt)}   ·   {item.LastResult}",18,96,width-36,42,10,false,Muted);
            int x=18;
            void ActionButton(string title,string operation,bool accent=false) {
                Btn(card,title,x,149,112,38,async () => await UpdateSchedule(item,operation),accent);
                x+=122;
            }
            ActionButton("Run now","run",true);
            if (item.Status == "active") ActionButton("Pause","pause");
            else if (item.Status == "paused") ActionButton("Resume","resume");
            if (goals.Any(g=>g.Id == item.LastGoalId)) {
                Btn(card,"Last run",x,149,112,38,()=>{
                    selectedGoal=item.LastGoalId;
                    page="Goals";
                    Draw(true);
                });
                x+=122;
            }
            ActionButton("Remove","remove");
        }
    }

    async Task ScheduleGoal(Goal? suggested) {
        if (busy || state == null) return;
        var candidates = (state.Goals ?? []).Where(g=>g.Schedulable).ToArray();
        if (candidates.Length == 0) return;
        var zone = ScheduleZone.SystemZone();
        using var dialog = new Form {
            Text="New schedule",ClientSize=new Size(Px(574),Px(570)),AutoScaleMode=AutoScaleMode.None,
            MinimizeBox=false,MaximizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog,
            StartPosition=FormStartPosition.CenterParent,Font=Font,Icon=Icon,BackColor=Cloud
        };
        var title = LabelFor(dialog,"Schedule a goal",22,9,530,40,17,true);
        LabelFor(dialog,"Goal template",24,55,524,24,10,true);
        var picker = Put(dialog,new ComboBox { DropDownStyle=ComboBoxStyle.DropDownList, AccessibleName="Goal template" },
            24,82,526,30);
        foreach (var goal in candidates)
            picker.Items.Add($"{goal.CreatedAt.LocalDateTime:d}  ·  {goal.Brief.ReplaceLineEndings("  ·  ")}");
        LabelFor(dialog,"Schedule name",24,123,270,23,10,true);
        var name = Put(dialog,new TextBox { MaxLength=60,AccessibleName="Schedule name" },24,150,274,30);
        LabelFor(dialog,"Repeat",316,123,126,23,10,true);
        var repeat = Put(dialog,new ComboBox { DropDownStyle=ComboBoxStyle.DropDownList,AccessibleName="Repeat" },
            316,150,122,30);
        foreach (var item in Frequencies) repeat.Items.Add(item.Name);
        repeat.SelectedIndex=0;
        var intervalLabel = LabelFor(dialog,"Minutes",454,123,96,23,10,true);
        var interval = Put(dialog,new NumericUpDown { Minimum=5,Maximum=10080,Value=30,AccessibleName="Interval minutes" },
            454,150,96,30);
        void FrequencyChanged() => interval.Visible = intervalLabel.Visible =
            Frequencies[repeat.SelectedIndex].Key=="interval";
        FrequencyChanged();
        repeat.SelectedIndexChanged += (_,_)=>FrequencyChanged();
        var start = TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow,zone.Clock).AddHours(1);
        LabelFor(dialog,"First run  ·  "+zone.Id,24,191,525,24,10,true);
        var date = Put(dialog,new DateTimePicker { Format=DateTimePickerFormat.Custom,CustomFormat="ddd, dd MMM yyyy",
            Value=start, AccessibleName="First date" },24,220,274,31);
        var clock = Put(dialog,new DateTimePicker { Format=DateTimePickerFormat.Custom, CustomFormat="HH:mm",
            ShowUpDown=true, Value=start, AccessibleName="Start time" },316,220,122,31);
        LabelFor(dialog,"Review the steps",24,265,525,26,11,true,Teal);
        var preview = Put(dialog,new TextBox { ReadOnly=true,Multiline=true,ScrollBars=ScrollBars.Vertical,
            BackColor=Color.White,AccessibleName="Steps and destinations" },24,295,526,130);
        var guidance = LabelFor(dialog,"",24,429,526,63,10,false,Muted);
        void UpdatePreview() {
            var goal = candidates[picker.SelectedIndex];
            string summary = goal.Brief.Split('\n')[0].Trim();
            name.Text = summary.Length > 60 ? summary[..59].TrimEnd() : summary;
            preview.Text = string.Join(Environment.NewLine,goal.Steps.Select((step,i) =>
                $"{i+1:D2}   {step.Title}" + (step.Kind == "action" ? $"  ·  {DeviceName(step.Target ?? goal.Target)}" : "")));
            if (goal.Mode == "write") preview.Text = goal.Brief.ReplaceLineEndings()+Environment.NewLine+Environment.NewLine+preview.Text;
            guidance.Text = goal.Mode == "write" ?
                "The coordinator must be running. Writing starts automatically. Review drafts under Goals." :
                "The coordinator must be running. Each receiving device still reviews its actions. Runs appear under Goals.";
        }
        picker.SelectedIndexChanged += (_,_)=>UpdatePreview();
        picker.SelectedIndex = Math.Max(0,Array.FindIndex(candidates,g=>g.Id == suggested?.Id));
        dialog.CancelButton=Btn(dialog,"Cancel",268,505,112,43,()=>dialog.DialogResult=DialogResult.Cancel);
        DateTime first = default;
        Btn(dialog,"Create schedule",395,505,155,43,()=>{
            first = date.Value.Date.AddHours(clock.Value.Hour).AddMinutes(clock.Value.Minute);
            string? issue = string.IsNullOrWhiteSpace(name.Text) ? "Enter a schedule name." : null;
            try { zone.FirstAt(first); } catch (UserError error) { issue=error.Message; }
            if (issue != null) {
                MessageBox.Show(dialog,issue,"Check the schedule",MessageBoxButtons.OK,MessageBoxIcon.Information);
                return;
            }
            var rule = Frequencies[repeat.SelectedIndex];
            string cadence = rule.Key=="interval" ? $"Every {interval.Value} minutes" : rule.Name;
            if (MessageBox.Show(dialog,$"Schedule “{name.Text.Trim()}”?\n\n{cadence}  ·  {first:ddd, d MMM yyyy HH:mm}  ·  {zone.Id}\nThe coordinator will copy the reviewed steps.",
                "Confirm schedule",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes)
                dialog.DialogResult=DialogResult.OK;
        },true);
        busy=true;
        DialogResult decision;
        try { decision=dialog.ShowDialog(this); } finally { busy=false; }
        if (decision != DialogResult.OK) return;
        await Run(async () => {
            await hub!.CreateSchedule(candidates[picker.SelectedIndex],name.Text,first,zone,
                Frequencies[repeat.SelectedIndex].Key,(int)interval.Value);
            page="Schedules";
            status.Text="Schedule created. Keep the coordinator running for scheduled work.";
        });
    }

    async Task UpdateSchedule(Schedule item,string op) {
        if (busy) return;
        string question = op switch {
            "remove" => "Remove this schedule? Any run already in progress may still finish.",
            "run" => $"Run “{item.Name}” now? Look under Goals for progress and results.",
            _ => ""
        };
        busy=true;
        try { if (question != "" && !Confirm(question)) return; }
        finally { busy=false; }
        await Run(async () => {
            await hub!.ScheduleCommand(op,item.Id);
            status.Text = op switch {
                "pause" => "Paused. Existing runs may finish.", "resume" => "Schedule resumed.",
                "remove" => "Schedule removed.", _ => "Run requested. See Goals for progress."
            };
        });
    }
}
