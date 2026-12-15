namespace Luma;

sealed partial class MainWindow {
    void RenderChoice(Snapshot snapshot,PlacementOffer offer,int width) {
        var alternative = snapshot.Candidate(offer,offer.Alternative);
        bool canApprove = alternative != null && Hub.CanApproveChoice(snapshot,offer,alternative);
        var card = Card(width,canApprove ? 288 : 232);
        var expiry = DateTimeOffset.FromUnixTimeMilliseconds(offer.Expires).LocalDateTime;
        LabelFor(card,"Choose a machine",18,10,width-172,28,13,true,Teal);
        Btn(card,"Discard",width-130,10,112,36,async () => await Run(async () => {
            await hub!.Discard(offer.Id);
            status.Text = "Request discarded.";
        }));
        LabelFor(card,$"The original machine was near its limit. Choose by {expiry:T}.",18,41,width-158,30,10,false,Muted);
        Put(card,new TextBox { Text=offer.Summary, ReadOnly=true, Multiline=true, ScrollBars=ScrollBars.Vertical,
            BorderStyle=BorderStyle.None, BackColor=Color.White, AccessibleName="Pending request" },18,76,width-36,42);
        Row(offer.Original,124,"Original","Keep");
        Row(offer.Alternative,175,"Alternative","Switch");
        if (canApprove && alternative != null) {
            LabelFor(card,"Skip the second prompt for this request only.",18,223,width-210,45,10,false,Muted);
            Btn(card,"Approve & run",width-178,226,160,40,async () => await Run(async () => {
                if (!Confirm($"Run on {alternative.Label} without a second prompt?\n\n{offer.Summary}")) return;
                var proposal = await hub!.Place(offer,alternative,true);
                status.Text = proposal.Reply;
            }),true);
        }

        void Row(string? id,int top,string role,string action) {
            var device = snapshot.Candidate(offer,id);
            string name = device == null ? "Unavailable" :
                device.Id == snapshot.Self ? $"{device.Name} (this PC)" : device.Label;
            LabelFor(card,$"{role}   ·   {name}",18,top,width-164,42,10,true,device == null ? Muted : Ink);
            if (device == null) return;
            var choose = Btn(card,action,width-130,top,112,39,async () => await Run(async () => {
                if (device.Shared && !Confirm($"Send this request to {device.Label}? The other account can read its contents.")) return;
                var proposal = await hub!.Place(offer,device);
                status.Text = proposal.Job != null ? $"Sent to {name} for review." : proposal.Reply;
            }));
            choose.AccessibleName = $"{action} · {name}";
        }
    }
}
