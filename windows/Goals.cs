namespace Luma;

sealed partial class MainWindow {
    string? selectedGoal;
    string routineDraft = "", writingDraft = "";

    string GoalStamp() => $"{state!.CanThink}|{selectedGoal}|" + string.Join(';',(state.Goals ?? []).Select(g =>
        $"{g.Id}.{g.State}.{g.Index}." + string.Join(',',g.Steps.Select(s => s.State+s.Detail?.Length))));

    void RenderGoals(int width) {
        var all = state!.Goals ?? [];
        if (all.FirstOrDefault(g => g.Id == selectedGoal) is Goal detail) {
            RenderGoal(width,detail);
            return;
        }
        var intro = Card(width,188);
        Orb(intro,width-108,20,84);
        LabelFor(intro,"What are you working toward?",20,16,width-146,41,15,true);
        LabelFor(intro,state.CanThink ?
            "Preview an ordered routine or ask your Mac to draft and refine a piece of writing." :
            "Run an ordered routine. Writing goals require enabled on-device intelligence on your Mac.",
            20,62,width-148,58,10,false,Muted);
        Btn(intro,"New routine",20,129,146,40,async () => await ComposeGoal(false),true);
        Btn(intro,"Writing goal",180,129,146,40,async () => await ComposeGoal(true)).Enabled = state.CanThink;
        foreach (var goal in all) {
            var card = Card(width,134);
            LabelFor(card,GoalLabel(goal),18,10,width-178,28,10,true,Teal);
            LabelFor(card,goal.Brief.ReplaceLineEndings("  ·  "),18,44,width-172,37,11,true);
            Btn(card,"View goal",width-140,45,118,38,() => { selectedGoal=goal.Id; Draw(true); });
            Progress(card,width,goal,100);
        }
    }

    string GoalLabel(Goal goal) {
        string type = goal.Mode == "write" ? "Writing" : $"Routine on {DeviceName(goal.Target)}";
        string phase = goal.State switch {
            "planned" => "Preview", "review" => "Ready for review", "active" => "In progress",
            "blocked" => "Needs attention", "complete" => "Complete", "cancelled" => "Stopped", _ => goal.State
        };
        return $"{type}  ·  {phase}";
    }

    static void Progress(Surface panel,int width,Goal goal,int y) {
        int count = goal.Steps.Count(s => s.State == "done");
        int total = Math.Max(1,goal.Steps.Length);
        Put(panel,new Panel { BackColor=Mist },20,y,width-154,6);
        if (count > 0) Put(panel,new Panel { BackColor=Teal },20,y,(width-154)*count/total,6);
        LabelFor(panel,$"{count} of {total} steps",width-119,y-10,105,25,9,false,Muted);
    }

    async Task ComposeGoal(bool writing) {
        if (busy || devices.SelectedItem is not Device device || state == null) return;
        string target = writing ? state.Self : device.Id;
        using var dialog = new Form { Text="Create a goal", ClientSize=new Size(Px(540),Px(444)),
            FormBorderStyle=FormBorderStyle.FixedDialog, MinimizeBox=false, MaximizeBox=false,
            StartPosition=FormStartPosition.CenterParent, Font=Font, Icon=Icon, BackColor=Cloud };
        LabelFor(dialog,writing ? "A writing goal" : $"Routine on {DeviceName(target)}",22,18,496,43,17,true);
        LabelFor(dialog,writing ?
            "Describe the audience, tone and result. Your Mac drafts and reviews the text. The final version stays in this goal." :
            "Enter up to eight commands, one per line. The receiving device reviews each action before it runs.",
            24,67,486,54,10,false,Muted);
        var field = Put(dialog,new TextBox { Text=writing ? writingDraft : routineDraft,
            Multiline=true, AcceptsReturn=true, MaxLength=1500, ScrollBars=ScrollBars.Vertical, AccessibleName="Goal brief",
            PlaceholderText=writing ? "Write a warm, concise invitation for a team lunch…" :
                "Note plan the launch\nSet a 15 minute timer" },24,135,492,222);
        dialog.CancelButton = Btn(dialog,"Cancel",233,378,116,43,() => dialog.DialogResult=DialogResult.Cancel);
        Btn(dialog,"Preview plan",361,378,155,43,() => {
            if (!string.IsNullOrWhiteSpace(field.Text)) dialog.DialogResult=DialogResult.OK;
            else field.Focus();
        },true);
        busy = true;
        DialogResult decision;
        try { decision=dialog.ShowDialog(this); } finally { busy=false; }
        if (decision != DialogResult.OK) return;
        string brief = field.Text;
        if (writing) writingDraft=brief; else routineDraft=brief;
        await Run(async () => {
            var plan = await hub!.Preview(writing ? "write" : "routine",brief,target);
            selectedGoal = plan.Id;
            if (writing) writingDraft=""; else routineDraft="";
            status.Text = "Review your plan and choose Start when ready.";
        });
    }

    void RenderGoal(int width,Goal goal) {
        var top = Card(width,222);
        Btn(top,"←  All goals",18,15,119,35,() => { selectedGoal=null; Draw(true); });
        LabelFor(top,GoalLabel(goal),155,14,width-175,38,11,true,Teal);
        Put(top,new TextBox { Text=goal.Brief, Multiline=true, ReadOnly=true, BorderStyle=BorderStyle.None,
            ScrollBars=ScrollBars.Vertical, BackColor=Color.White, AccessibleName="Goal brief" },20,68,width-40,50);
        Progress(top,width,goal,132);
        int x=18;
        void Command(string label, string op,bool accent=false) {
            Btn(top,label,x,164,128,40,async () => await ChangeGoal(goal,op),accent);
            x+=140;
        }
        switch (goal.State) {
            case "planned": Command("Start","start",true); break;
            case "blocked": Command("Retry step","retry",true); break;
            case "review": Command("Accept","accept",true); break;
            case "active" when goal.Target == state!.Self && goal.Steps.Any(step =>
                step.JobId != null && state.Jobs.Any(j => j.Id == step.JobId && j.Status == "pending")):
                Btn(top,"Requests",x,164,128,40,() => { page="Companion"; Draw(true); },true);
                x+=140;
                break;
        }
        if (goal.State is "complete" or "cancelled") Command("Remove","remove");
        else Command("Stop","cancel");
        if (goal.Draft.Length > 0) Btn(top,"Copy draft",x,164,128,40,() => CopyText(goal.Draft));
        if (goal.Schedulable) {
            var plan = Card(width,72);
            LabelFor(plan,"Run this plan later or on a repeating schedule.",18,11,width-184,50,10,false,Muted);
            Btn(plan,"Schedule…",width-148,16,128,40,async () => await ScheduleGoal(goal));
        }
        for (int i=0;i<goal.Steps.Length;i++) {
            var step=goal.Steps[i];
            string detail=step.Detail ?? "";
            int textHeight = detail.Length switch { 0 => 0, < 110 => 55, < 380 => 102, _ => 238 };
            var stage = Card(width,72+textHeight);
            LabelFor(stage,$"{i+1:D2}",17,12,38,42,12,true,Teal);
            LabelFor(stage,step.Title,57,9,width-192,48,11,true);
            LabelFor(stage,step.State.ToUpperInvariant(),width-125,13,106,36,9,true,
                step.State is "running" or "done" ? Teal : Muted).TextAlign=ContentAlignment.MiddleRight;
            if (textHeight > 0) Put(stage,new TextBox { Text=detail.ReplaceLineEndings(), ReadOnly=true,
                Multiline=true, ScrollBars=ScrollBars.Vertical, BorderStyle=BorderStyle.None, BackColor=Color.White,
                AccessibleName=step.Title },20,59,width-40,textHeight);
        }
    }

    async Task ChangeGoal(Goal goal,string op) {
        if (busy) return;
        string question = op switch {
            "retry" => "Check the device first. A previous action might have finished without a receipt. Retry this step?",
            "cancel" => "Stop this goal? An action already running may still finish.",
            "remove" => "Remove the goal and its saved draft? Completed device actions stay in effect.",
            _ => ""
        };
        if (question != "" && !Confirm(question)) return;
        await Run(async () => {
            var updated = await hub!.Change(op,goal.Id);
            if (op == "remove") selectedGoal=null;
            status.Text = op == "remove" ? "Goal removed." : GoalLabel(updated);
        });
    }
}
