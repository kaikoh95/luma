namespace Luma;

sealed partial class MainWindow {
    ChatTurn? turn;
    Job? turnJob;
    (Guid Chat,Guid Turn)? expandedUsage;
    static readonly Color ReceiptInk = Color.FromArgb(8,121,110);
    string? restoredTarget;
    Button send = null!;
    readonly RunStream progress;
    bool foreground, connected;
    (Guid Chat,Guid Turn)? pendingReceipt;
    sealed record LiveFields((Guid Chat,Guid Turn) Key,Label Title,Label Step,Label Previous,Label Clock,Label? Count);
    LiveFields? liveFields;
    Button? pauseAction;

    bool ViewingChat => foreground && connected && Visible && !Disposing && !IsDisposed &&
        WindowState!=FormWindowState.Minimized && page=="Companion";

    void FollowProgress() {
        progress.Follow(hub,state,turn,ViewingChat);
        UpdateLiveLabels();
    }

    void OnProgress(bool ended) {
        if (!ViewingChat || turn?.Working!=true || turn.ChatId!=hub?.ChatId) return;
        if (ended) {
            pendingReceipt = turn.ReceiptKey();
            RefreshIfPending();
        } else UpdateLiveLabels();
    }

    void RefreshIfPending() {
        if (busy || pendingReceipt is not {} key) return;
        pendingReceipt = null;
        // A concurrent state read may already have taken care of this result.
        if (ViewingChat && turn?.Working==true && turn.ReceiptKey()==key && hub?.ChatId==key.Chat)
            _ = Run();
    }

    // No timer per turn. The normal state poll also advances the minute
    // label, separately from the screen reader's polite stage announcement.
    void UpdateLiveLabels() {
        if (pauseAction is { IsDisposed:false } pause && state!=null && hub!=null && turn!=null &&
            Equals(pause.Tag,turn.ReceiptKey())) {
            bool available = connected && hub.CanPause(state,turn,progress.Checkpoint);
            if (!available && pause.Focused) feed.Controls.Find("TurnSteer",true).FirstOrDefault()?.Focus();
            pause.Visible = available;
        }
        if (liveFields is not {} fields || fields.Step.IsDisposed || page!="Companion" ||
            turn?.Working!=true || fields.Key!=turn.ReceiptKey() || turn.ChatId!=hub?.ChatId) return;
        var live = progress.Current;
        string text = live?.Text ?? turn.Detail;
        if (live!=null && live.Target!=turn.Target) text += "  ·  "+DeviceName(live.Target);
        string previous = live?.Previous is string prior ? "Earlier  ·  "+prior : "";
        fields.Title.Text = live!=null ? "Agent  ·  Live" : turn.State=="queued" ? "Agent  ·  Queued" : "Agent  ·  Working";
        fields.Step.Height = Px(previous.Length==0 ? 48 : 25);
        if (fields.Step.Text!=text) fields.Step.Text = text;
        fields.Previous.Text = previous;
        fields.Previous.Visible = previous.Length>0;
        fields.Clock.Text = LiveStep.Elapsed(live?.StartedAt ?? turn.Agent?.StartedAt,DateTimeOffset.UtcNow);
        if (fields.Count!=null) fields.Count.Text = turn.Agent!.StepLabel(live?.StepCount);
    }

    RadioButton ModeOption(string title,int left,bool useAgent) {
        var option = Put(compose,new RadioButton {
            Appearance=Appearance.Button,FlatStyle=FlatStyle.Flat,UseVisualStyleBackColor=false,
            Text=title,TextAlign=ContentAlignment.MiddleCenter,Font=Face(10,true),Cursor=Cursors.Hand,
            AccessibleName=title+" mode",BackColor=Mist,ForeColor=ReceiptInk
        },left,108,82,40);
        option.FlatAppearance.BorderColor = ReceiptInk;
        option.FlatAppearance.CheckedBackColor = ReceiptInk;
        option.CheckedChanged += (_,_) => {
            if (!option.Checked || state == null || mode.Selected == useAgent) return;
            mode.Select(state,useAgent);
            ShowAgent();
            Activity();
        };
        return option;
    }

    void ShowProvider(Label label,string draft) {
        if (state == null) return;
        var (text,warning) = mode.Disclosure(state,draft);
        if (label.Text!=text) label.Text = text;
        label.ForeColor = warning ? Color.FromArgb(143,69,24) : ReceiptInk;
    }

    void ShowAgent() {
        if (state == null || hub == null || input.IsDisposed) return;
        mode.Sync(state,hub.ChatId,input.TextLength>0);
        bool enabled = state.CanUseAgent || mode.Selected;
        if (enabled != agentVisible) {
            int extra = enabled ? Px(46) : -Px(46);
            agentVisible = enabled;
            compose.SetBounds(compose.Left,compose.Top-extra,compose.Width,compose.Height+extra);
            feed.Height -= extra;
            chatOption.Visible = agentOption.Visible = agentHint.Visible = enabled;
        }
        ShowProvider(provider,input.Text);
        input.PlaceholderText = turn?.Active == true ? "Write revised instructions…" :
            mode.Selected ? "Give Agent a task…" : "Ask Luma to do something…";
        if (enabled) {
            chatOption.Checked = !mode.Selected;
            agentOption.Checked = mode.Selected;
            agentOption.Enabled = state.CanUseAgent;
            foreach (var option in new[] { chatOption,agentOption }) {
                option.ForeColor = option.Checked ? Color.White : ReceiptInk;
                option.FlatAppearance.MouseOverBackColor = option.Checked ? ReceiptInk : Color.White;
                option.FlatAppearance.MouseDownBackColor = option.Checked ? Ink : Mist;
            }
            agentOption.AccessibleDescription = state.Agent?.Label ?? "Agent unavailable";
            chatOption.AccessibleDescription = "Regular chat. Type Agent: for one Agent task.";
            agentHint.Text = !state.CanUseAgent ? "Select Chat to send this draft without Agent." :
                mode.Selected ? "Agent can use built-in tools on authorized devices." :
                AgentService.Requested(input.Text) ? "The Agent: prefix runs this message with Agent." :
                "Regular chat. Select Agent for multi-step tasks.";
        }
    }

    // A state summary is sufficient while the coordinator works. Read a final
    // result once per transition, including after app restart or reopening a chat.
    async Task RefreshChat() {
        if (hub == null || state?.ChatSessions == null) return;
        var latest = state.Latest(hub.ChatId);
        if (latest == turn) {
            if (latest == null && status.Text == "Checking for the latest result…")
                status.Text = "This chat is no longer available.";
            return;
        }
        if (turn?.RefreshReceipt(latest) is {} refreshed) {
            turn = refreshed;
            return;
        }
        if (turn == null && latest != null && input.TextLength == 0) restoredTarget = latest.OriginalTarget;
        if (latest == null || latest.Active) {
            turn = latest;
            turnJob = null;
            answer = "";
            if (page == "Companion") status.Text = latest?.Detail ?? "This chat is no longer available.";
            return;
        }
        var restored = await hub.CheckTurn(latest);
        ShowTurn(restored.Session,restored.Result);
    }

    void ShowTurn(ChatTurn? next,Proposal? result) {
        turn = next;
        turnJob = result?.Job;
        answer = result is { Job:null, OfferId:null } ? result.Reply ?? "" : "";
        if (next?.Active == true) answer = "";
        if (next?.State == "stopped") answer = next.Detail;
        if (page == "Companion")
            status.Text = next?.Active == true ? next.Detail :
                turnJob != null ? next?.Detail ?? "Check the request below." :
                result?.OfferId != null ? result.Reply :
                next?.Paused==true ? "Agent paused. Review the verified work when you’re ready." :
                next?.State is "failed" or "stopped" ? "Check the latest result." : "Luma replied.";
    }

    string ChatsStamp() => $"{hub?.ChatId}|{state!.ChatSessions!=null}|" + string.Join('|',
        state.RetainedChats.Select(t => $"{t.ChatId}/{t.TurnId}/{t.UpdatedAt.UtcTicks}/{t.Target}/{t.ChatLabel}/"+
            $"{t.Agent!=null}/{state.ChatUsage(t.ChatId)?.Requests}/{t.Detail}"));

    void RenderChats(int width) {
        var snapshot = state!;
        var chats = snapshot.RetainedChats.ToArray();
        Button ActionFor(Surface card,string label, Guid? id, int top, bool primary=false) {
            var button = Btn(card,label,width-148,top,130,40,async () => await ChooseChat(id),primary);
            button.Name = "ChooseChat";
            button.Tag = id ?? Guid.Empty;
            return button;
        }
        var intro = Card(width,88);
        LabelFor(intro,"Chats on this PC",18,10,width-178,32,13,true);
        LabelFor(intro,"Latest activity for this pairing",18,43,width-178,29,10,false,Muted);
        ActionFor(intro,"New chat",null,24,true);
        if (chats.Length == 0) {
            var help = snapshot.ChatSessions == null
                ? "This coordinator doesn’t support reopening chats. You can still start a new chat."
                : "No saved chats yet. Send a request in Companion to start one.";
            LabelFor(Card(width,92),help,18,14,width-36,64,11,false,Muted);
            return;
        }
        foreach (var chat in chats) {
            bool current = chat.ChatId == hub!.ChatId;
            string kind = chat.Agent == null ? "Chat" : "Agent";
            string title = $"{kind}  ·  {chat.ChatLabel}" + (current ? "  ·  Current" : "");
            string when = chat.UpdatedAt.LocalDateTime.ToString("g");
            string id = chat.ChatId.ToString("N")[..6];
            string machine = DeviceName(chat.Target);
            var usage = snapshot.ChatUsage(chat.ChatId);
            string count = usage == null ? "" : usage.Requests == 1 ? "  ·  1 request" : $"  ·  {usage.Requests:N0} requests";
            var card = Card(width,115);
            if (current) card.BackColor = Mist;
            LabelFor(card,title,18,10,width-180,30,11,true,current || chat.Active ? ReceiptInk : Ink);
            LabelFor(card,$"{id}  ·  {when}{count}",18,40,width-180,26,10,false,Muted);
            string detail = string.IsNullOrWhiteSpace(chat.Detail) ? machine : machine+"  ·  "+chat.Detail;
            LabelFor(card,detail,18,71,width-36,28);
            var open = ActionFor(card,current ? "Return to chat" : "Open chat",chat.ChatId,16,current);
            open.AccessibleName = $"{open.Text}, {title}, {id}, {machine}, {when}";
        }
    }

    async Task ChooseChat(Guid? id = null) {
        if (id.HasValue && id == hub?.ChatId) {
            OpenScreen(ScreenPage.Home);
            input.Focus();
            return;
        }
        if (busy || hub == null || state == null) return;
        await Run(() => {
            if (id.HasValue) hub.ReopenChat(state,id.Value,SaveSession);
            else hub.NewChat(SaveSession);
            turn = null;
            turnJob = null;
            restoredTarget = null;
            answer = "";
            selectedGoal = null;
            page = "Companion";
            status.Text = id.HasValue ? "Checking for the latest result…" : "Started a new chat. Previous usage stays in your account total.";
            Draw(true);
            input.Focus();
            return Task.CompletedTask;
        });
    }

    async Task StopTurn(ChatTurn selected) {
        if (turn != selected || !selected.Active || busy) return;
        progress.Stop();
        await Run(async () => {
            status.Text = "Stopping this request…";
            var stopped = await hub!.CheckTurn(selected,true);
            ShowTurn(stopped.Session,stopped.Result);
        });
    }

    // Recovery never edits the main composer or selected device. A separate,
    // short-lived field contains the only text supplied by this client.
    string? ReviewFollowUp(Continuation review,ChatTurn selected) {
        var route=review.Route;
        using var dialog = new Form { Text="Continue Agent task", ClientSize=new Size(Px(578),Px(546)),
            FormBorderStyle=FormBorderStyle.FixedDialog, MinimizeBox=false, MaximizeBox=false,
            StartPosition=FormStartPosition.CenterParent, Font=Font, Icon=Icon, BackColor=Cloud };
        LabelFor(dialog,"Continue verified work",22,10,531,40,17,true);
        string chat = route.Chat.ToString("N")[..6];
        LabelFor(dialog,$"Chat {chat}   ·   {selected.UpdatedAt.LocalDateTime:g}   ·   Previous run with "+
            AgentService.DisplayName(selected.Agent?.Provider),24,50,530,26,10,false,Muted);
        LabelFor(dialog,"Original machine  ·  "+route.Machine,24,79,530,31,11,true,ReceiptInk);
        LabelFor(dialog,route.Service.Label,24,111,530,47,10,true,
            route.Service.External ? Color.FromArgb(143,69,24) : ReceiptInk);
        LabelFor(dialog,"Original task",24,163,530,24,10,true);
        Put(dialog,new TextBox { Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,BackColor=Color.White,
            AccessibleName="Original task",Text=review.Goal?.ReplaceLineEndings() ??
                "This coordinator does not include the original instructions. Check this chat before continuing." },
            24,190,530,78);
        LabelFor(dialog,"Continue starts a new turn in this chat with the original task and verified work. Agent can use authorized tools again.",
            24,273,530,47,10,false,Muted);
        LabelFor(dialog,"Follow-up for Agent",24,325,530,25,10,true);
        var field = Put(dialog,new TextBox { Text="Continue from the last verified step.", Multiline=true,
            AcceptsReturn=true, MaxLength=2000, ScrollBars=ScrollBars.Vertical, AccessibleName="Follow-up for Agent" },
            24,353,530,103);
        dialog.CancelButton = Btn(dialog,"Back",263,480,110,42,() => dialog.DialogResult=DialogResult.Cancel);
        var confirm = Btn(dialog,"Continue task",385,480,169,42,() => dialog.DialogResult=DialogResult.OK,true);
        confirm.BackColor = ReceiptInk;
        field.TextChanged += (_,_) => confirm.Enabled = !string.IsNullOrWhiteSpace(field.Text) &&
            !field.Text.Trim().Equals("Agent:",StringComparison.OrdinalIgnoreCase);
        dialog.Shown += (_,_) => { field.Focus();field.SelectAll(); };
        return dialog.ShowDialog(this)==DialogResult.OK ? field.Text : null;
    }

    async Task RecoverTurn(ChatTurn selected,bool pause) {
        if (busy || !connected || hub==null || state==null || turn!=selected) return;
        var owner=hub;
        var snapshot=state;
        var checkpoint=progress.Checkpoint;
        await Run(async () => {
            try {
                if (pause) {
                    status.Text="Pausing at the last verified step…";
                    progress.Stop();
                    var response=await owner.PauseTurn(snapshot,selected,checkpoint);
                    ShowTurn(response.Session,response.Result);
                } else {
                    status.Text="Checking the original task…";
                    var review=await owner.ReviewContinuation(snapshot,selected);
                    if (hub!=owner || turn!=selected || page!="Companion" || IsDisposed) return;
                    var follow=ReviewFollowUp(review,selected);
                    if (follow==null) { status.Text="Review closed. No instructions sent."; return; }
                    status.Text="Checking access before continuing…";
                    var response=await owner.ContinueTurn(review,follow);
                    ShowTurn(response.Session,response);
                }
                Draw(true);
            } catch (Revoked) { throw; }
            catch (Exception error) {
                // Hide stale recovery controls until an ordinary poll reconciles
                // this turn. A late reply is never a reason to submit again.
                connected=false;
                progress.Stop();
                Draw();
                if (error is UserError) throw;
                throw new UserError("Couldn’t confirm the task status. Check the latest result before trying again.");
            }
        });
    }

    void RequireDevice() {
        status.Text = "The previous device is unavailable. Choose a device before sending.";
        devices.Focus();
    }

    async Task Ask() {
        if (busy || hub == null || state == null) return;
        if (devices.SelectedItem is not Device target) { RequireDevice(); return; }
        if (turn is { Active:true } active) {
            await Steer(active);
            return;
        }
        if (!string.IsNullOrWhiteSpace(input.Text)) await Submit(input.Text,target.Id);
    }

    async Task Steer(ChatTurn selected) {
        if (busy || hub == null || state == null || turn != selected || !selected.Active) return;
        if (devices.SelectedItem is not Device destination) { RequireDevice(); return; }
        string draft = input.Text;
        using var dialog = new Form { Text="Steer this request", ClientSize=new Size(Px(554),Px(440)),
            FormBorderStyle=FormBorderStyle.FixedDialog, MinimizeBox=false, MaximizeBox=false,
            StartPosition=FormStartPosition.CenterParent, Font=Font, Icon=Icon, BackColor=Cloud };
        LabelFor(dialog,"Revise the instructions",22,13,510,41,17,true);
        LabelFor(dialog,"This stops the current turn and sends your revision. Actions already running on a device may still finish.",
            24,57,506,47,10,false,Muted);
        LabelFor(dialog,"Send to  ·  "+DeviceName(destination.Id),24,107,506,29,11,true,Teal);
        var field = Put(dialog,new TextBox { Text=draft, Multiline=true, AcceptsReturn=true,
            MaxLength=2000, ScrollBars=ScrollBars.Vertical, AccessibleName="Revised instructions",
            PlaceholderText="What should Luma do instead?" },24,144,506,154);
        var notice = LabelFor(dialog,"",24,305,506,50,10,false);
        notice.LiveSetting = System.Windows.Forms.Automation.AutomationLiveSetting.Polite;
        field.TextChanged += (_,_) => ShowProvider(notice,field.Text);
        ShowProvider(notice,field.Text);
        dialog.CancelButton = Btn(dialog,"Back",257,372,108,42,() => dialog.DialogResult=DialogResult.Cancel);
        var submit = Btn(dialog,"Steer and send",377,372,153,42,() => {
            if (!string.IsNullOrWhiteSpace(field.Text)) dialog.DialogResult=DialogResult.OK;
        },true);
        submit.Enabled = !string.IsNullOrWhiteSpace(field.Text);
        field.TextChanged += (_,_) => submit.Enabled = !string.IsNullOrWhiteSpace(field.Text);
        busy = true;
        DialogResult decision;
        try { decision=dialog.ShowDialog(this); } finally { busy=false; }
        if (decision != DialogResult.OK) return;
        input.Text = field.Text.ReplaceLineEndings(" ");
        await Submit(field.Text,destination.Id,selected);
    }

    async Task Submit(string request,string destination,ChatTurn? replace = null) {
        if (state == null || hub == null || busy) return;
        if (request.Trim().Equals("Agent:",StringComparison.OrdinalIgnoreCase)) {
            status.Text = "Describe the task after Agent.";
            input.Focus();
            return;
        }
        if (!state.CanUseAgent && (mode.Selected || AgentService.Requested(request))) {
            status.Text = "Agent is unavailable. Review your chat mode before sending.";
            input.Focus();
            return;
        }
        var snapshot = state;
        bool agent = mode.Selected;
        string sentDraft = input.Text;
        page = "Companion";
        Draw(true);
        await Run(async () => {
            if (replace!=null) progress.Stop();
            status.Text = replace == null ? "Asking Luma…" : "Sending revised instructions…";
            var proposal = await hub.SendTurn(snapshot,request,destination,replace,agent);
            if (input.Text == sentDraft) input.Clear();
            ShowTurn(proposal.Session,proposal);
            Draw(true);
        });
    }

    CheckBox? ReceiptToggle() => feed.Controls.Find("AgentUsage",true).OfType<CheckBox>().FirstOrDefault();

    void RenderRunUsage(Surface card,int width,int top,ChatTurn current,RunUsage usage) {
        string title = current.Active ? "Usage so far" : current.Interrupted ? "Recorded usage" :
            current.Agent==null ? "This turn" : "Run usage";
        string summary = usage.Summary(current.Active,current.Interrupted);
        Label TextBlock(string value,int y,int available,bool bold) {
            var label = LabelFor(card,value,18,0,available,22,10,bold,bold ? ReceiptInk : Ink);
            label.Top = y;
            label.AutoEllipsis = false;
            label.MaximumSize = new Size(Px(available),0);
            label.AutoSize = true;
            label.AccessibleName = value.Replace("≈ ","Estimated ");
            return label;
        }
        var line = TextBlock(title+"  ·  "+summary,Px(top+8),width-(usage.NoCalls ? 36 : 152),true);
        int bottom = Math.Max(line.Bottom+Px(12),Px(top+47));
        if (current.Interrupted) {
            var note = TextBlock("Usage from interrupted calls may arrive later or go unreported.",bottom,width-36,false);
            bottom = note.Bottom+Px(12);
        }
        card.Height = bottom;
        if (usage.NoCalls) return;
        string info = usage.Details();
        if (current.Agent is { Rounds: > 0 } run)
            info += $"\nPlanning rounds  {run.Rounds:N0}" + (run.AutoSteps ? "  ·  Automatic" : "");
        var details = TextBlock(info,bottom,width-36,false);
        var toggle = Put(card,new CheckBox {
            Appearance=Appearance.Button,TextAlign=ContentAlignment.MiddleCenter,Cursor=Cursors.Hand,
            Font=Face(10,true),ForeColor=Ink,BackColor=Color.White,FlatStyle=FlatStyle.Flat,
            AccessibleName=current.Agent==null ? "Chat turn usage details" : "Agent usage details",AccessibleDescription=line.AccessibleName,
            Name="AgentUsage",Tag=current.ReceiptKey(),Checked=expandedUsage==current.ReceiptKey()
        },width-121,top,103,36);
        toggle.FlatAppearance.BorderColor = Teal;
        toggle.FlatAppearance.CheckedBackColor = Color.White;
        void Apply() {
            toggle.Text = toggle.Checked ? "Hide details" : "Details";
            details.Visible = toggle.Checked;
            card.Height = toggle.Checked ? details.Bottom+Px(15) : bottom;
        }
        toggle.CheckedChanged += (_,_) => {
            expandedUsage = toggle.Checked ? current.ReceiptKey() : null;
            Apply();
        };
        Apply();
    }

    void RenderTurn(int width,ChatTurn current) {
        var steps = current.Agent?.Recent.ToArray() ?? [];
        var card = Card(width,134+steps.Length*34);
        card.BackColor = Mist;
        string title = current.State switch {
            "running" => "Working", "queued" => "Queued",
            "waiting" => current.GoalId != null ? "Goal in progress" : "Waiting for a device",
            "review" => "Ready for review", "failed" => "Needs attention", _ => "Latest turn"
        };
        var destination = DeviceName(current.Target);
        Label? summary = null;
        if (current.Agent is AgentProgress run) {
            if (current.State == "complete") title = "Complete";
            if (current.State == "stopped") title = current.Paused ? "Paused" : "Stopped";
            title = "Agent  ·  "+title;
            destination = AgentService.DisplayName(run.Provider)+"  ·  "+destination;
            string count = run.StepLabel(), duration = current.Working ? "" : run.RunTime();
            if (count.Length>0 || duration.Length>0) {
                string caption = string.Join("  ·  ",new[] { count,duration.Length>0 ? "Run time  "+duration : "" }
                    .Where(value=>value.Length>0));
                summary = LabelFor(card,caption,18,120,width-36,26,10,true,ReceiptInk);
                summary.AccessibleDescription = "Attempted tool steps. Run time includes waiting.";
                card.Height += Px(26);
            }
        }
        bool workingAgent = current.Working && current.Agent!=null;
        var heading = LabelFor(card,title,18,10,width-(workingAgent ? 338 : 242),32,13,true,ReceiptInk);
        if (current.Working && current.Agent?.Live==true) {
            LabelFor(card,destination,18,45,width-164,26,10,true);
            var elapsed = LabelFor(card,"",width-146,45,128,26,10,false,Muted);
            elapsed.TextAlign = ContentAlignment.MiddleRight;
            var stage = LabelFor(card,current.Detail,18,71,width-36,48,10,true,ReceiptInk);
            var prior = LabelFor(card,"",18,96,width-36,23,10,false,Muted);
            liveFields = new(current.ReceiptKey(),heading,stage,prior,elapsed,summary);
            UpdateLiveLabels();
            stage.LiveSetting = System.Windows.Forms.Automation.AutomationLiveSetting.Polite;
        } else {
            LabelFor(card,destination,18,45,width-36,26,10,true);
            string detail = current.Detail;
            if (current.Resumable && hub?.CanContinue(state!,current)!=true)
                detail = "To continue, check Agent access and reconnect the original machine.";
            LabelFor(card,detail,18,71,width-36,49,10,false,Muted);
        }
        int top = summary!=null ? 146 : 120;
        if (current.Agent?.Checks is {} checks) {
            LabelFor(card,checks.Label,18,top,width-36,26,10,true,ReceiptInk);
            card.Height += Px(26);
            top += 26;
        }
        for(int i=0;i<steps.Length;i++) {
            var step = steps[i];
            var line = LabelFor(card,step.Line,18,top+34*i,width-36,32,10,false,
                step.State=="failed" ? Color.FromArgb(143,69,24) : Ink);
            line.AccessibleName = step.State+" · "+step.Title+" · "+step.Detail;
        }
        if (current.TurnUsage is { Calls: >= 0 } counts)
            RenderRunUsage(card,width,top+6+steps.Length*34,current,counts);
        if (current.Active) {
            if (workingAgent) {
                pauseAction = Btn(card,"Pause",width-318,12,86,38,async () => await RecoverTurn(current,true));
                pauseAction.Name = "TurnPause";
                pauseAction.Tag = current.ReceiptKey();
                pauseAction.BackColor = Color.White;
                pauseAction.ForeColor = ReceiptInk;
                pauseAction.AccessibleDescription = "Pause at a verified step. You can review and continue this task later.";
                pauseAction.Visible = connected && hub?.CanPause(state!,current,progress.Checkpoint)==true;
            }
            var stop = Btn(card,"Stop",width-222,12,90,38,async () => await StopTurn(current));
            stop.AccessibleDescription = "End this request without saving a checkpoint.";
            stop.ForeColor = ReceiptInk;
            stop.Name = "TurnStop";
            var steer = Btn(card,"Steer…",width-122,12,104,38,async () => await Steer(current),true);
            steer.Enabled = devices.SelectedItem is Device;
            steer.Name = "TurnSteer";
            stop.Tag = steer.Tag = current.ReceiptKey();
        } else if (connected && hub?.CanContinue(state!,current)==true) {
            var resume = Btn(card,"Continue…",width-152,12,134,38,async () => await RecoverTurn(current,false),true);
            resume.Name = "TurnContinue";
            resume.Tag = current.ReceiptKey();
            resume.AccessibleDescription = "Review the task, original device, provider and follow-up before sending.";
            resume.BackColor = ReceiptInk;
        } else if (current.GoalId != null && state?.Goals?.Any(g => g.Id == current.GoalId) == true) {
            Btn(card,"View goal",width-148,15,130,38,() => {
                selectedGoal=current.GoalId;
                page="Goals";
                Draw(true);
            },true);
        }
    }
}
