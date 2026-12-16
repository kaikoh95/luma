namespace Luma;

sealed partial class MainWindow {
    string UsageStamp() {
        var report = state?.Metrics;
        return report == null ? "" : $"{hub?.ChatId}|{report.Total}|{report.RoleTotals()}|" +
            string.Join('|',state?.ChatSessions?.Select(t => $"{t.ChatId}/{t.State}") ?? []) + "|" + string.Join('|',
            report.Sessions.Select(row => $"{row.Id}/{row.Here}/{row.UpdatedAt.UtcTicks}"));
    }

    void RenderUsage(int width) {
        if (state?.Metrics is not UsageReport report || hub == null) {
            LabelFor(Card(width,80),"This coordinator isn’t reporting usage yet.",20,15,width-40,50,11,false,Muted);
            return;
        }
        var current = report.Current(hub.ChatId);
        var here = SummaryCard(width,"This chat",current,true,report.Delegated(hub.ChatId));
        Btn(here,"New chat",width-152,16,132,39,async () => await ChooseChat(),true);
        var note=Card(width,72);
        UsageLines(note,width,14,"Luma is free. No extra subscription. Your provider’s rates and limits still apply.",
            "≈ marks estimates. Partial totals have missing reports. Check your provider’s bill for actual costs.");
        SummaryCard(width,"Account total",report.Total,false,report.RoleTotals());
        if (report.Sessions.Length == 0) return;
        LabelFor(Card(width,56),"Recent sessions",20,8,width-40,40,13,true);
        foreach (var row in report.Sessions.OrderByDescending(item => item.UpdatedAt)) {
            string title = row.IsCurrent(hub.ChatId) ? "This chat" : row.Category + "  ·  " + row.Id[..Math.Min(row.Id.Length,6)];
            string device = row.Here switch { true => "  ·  This PC", false => "  ·  Another device", _ => "" };
            var detail = Card(width,132);
            var chat = row.Here == true && Guid.TryParse(row.Id,out var id) ? state.Latest(id) : null;
            if (chat != null)
                Btn(detail,chat.Active ? "Resume" : "Open chat",width-141,6,123,35,async () => await ChooseChat(chat.ChatId));
            LabelFor(detail,$"{title}{device}  ·  {row.UpdatedAt.LocalDateTime:g}",20,8,width-(chat == null ? 40 : 168),29,10,true);
            LabelFor(detail,row.TokenLabel,20,39,width-40,29,10,true,ReceiptInk);
            UsageLines(detail,width,70,row.Split,Counts(row),Breakdown(row));
        }
    }

    // Long model names and small quoted costs need room to wrap. Measure
    // a single label per card to keep long session lists responsive.
    static void UsageLines(Surface card,int width,int top,params string[] lines) {
        string text=string.Join("\n",lines.Where(s=>s.Length>0));
        var label=LabelFor(card,text,20,top,width-40,26,10,false,Muted);
        label.AutoEllipsis=false;
        label.MaximumSize=new Size(Px(width-40),0);
        label.AutoSize=true;
        label.AccessibleName=text.Replace("≈ ","Estimated ");
        card.Height=label.Bottom+Px(15);
    }

    static string Breakdown(UsageTotals usage) {
        var lines=new List<string> { usage.Cache,usage.Reported,Reports(usage) };
        if (usage.Ms>0 || usage.Failed>0) lines.Add(Timing(usage));
        if (usage is UsageEntry entry) lines.Add(entry.ModelDetails());
        return string.Join("\n",lines.Where(s=>s.Length>0));
    }

    static string Counts(UsageTotals usage) =>
        $"Requests  {usage.Requests:N0}   ·   Calls  {usage.Calls:N0}   ·   Cost  {usage.Amount}";

    static string Reports(UsageTotals usage) =>
        $"Calls with measured tokens  {usage.Measured:N0}   ·   Missing token reports  {usage.MissingUsage:N0}";

    static string Timing(UsageTotals usage) =>
        $"Time in model calls  {usage.Ms:N0} ms     ·     Failed calls  {usage.Failed:N0}";

    Surface SummaryCard(int width, string title, UsageTotals? usage, bool current, string work) {
        var card = Card(width,110);
        if (current) card.BackColor = Mist;
        LabelFor(card,title,20,10,width-181,32,12,true);
        if (usage==null) {
            UsageLines(card,width,62,"No totals for this chat in recent sessions. Earlier usage is included in the account total.");
            return card;
        }
        LabelFor(card,usage.TokenLabel,20,48,width-40,37,15,true,ReceiptInk);
        UsageLines(card,width,88,usage.Split,Counts(usage),Breakdown(usage),work);
        return card;
    }
}
