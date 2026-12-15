namespace Luma;

sealed partial class MainWindow {
    string UsageStamp() {
        var report = state?.Metrics;
        return report == null ? "" : $"{hub?.ChatId}|{report.Total}|" + string.Join('|',
            report.Sessions.Select(row => $"{row.Id}/{row.Here}/{row.UpdatedAt.UtcTicks}"));
    }

    void RenderUsage(int width) {
        if (state?.Metrics is not UsageReport report || hub == null) {
            LabelFor(Card(width,80),"This Mac isn’t reporting usage yet.",20,15,width-40,50,11,false,Muted);
            return;
        }
        var current = report.Current(hub.ChatId);
        var here = SummaryCard(width,"This chat",current ?? UsageTotals.Empty,true);
        Btn(here,"New chat",width-152,16,132,39,() => {
            if (hub == null || busy) return;
            hub.NewChat();
            answer = "";
            selectedGoal = null;
            page = "Companion";
            status.Text = "Started a new chat. Previous usage stays in your account total.";
            Draw(true);
            input.Focus();
        },true);
        LabelFor(Card(width,83),"Token counts are estimates. Apple Intelligence runs locally on the Mac at no API cost. Simple commands can use zero model calls.",
            20,8,width-40,67,10,false,Muted);
        SummaryCard(width,"Account total",report.Total,false);
        if (report.Sessions.Length == 0) return;
        LabelFor(Card(width,56),"Recent sessions",20,8,width-40,40,13,true);
        foreach (var row in report.Sessions.OrderByDescending(item => item.UpdatedAt)) {
            string title = row.IsCurrent(hub.ChatId) ? "This chat" : row.Category + "  ·  " + row.Id[..Math.Min(row.Id.Length,6)];
            string device = row.Here switch { true => "  ·  This PC", false => "  ·  Another device", _ => "" };
            var detail = Card(width,row.Ms > 0 || row.Failed > 0 ? 141 : 113);
            LabelFor(detail,$"{title}{device}  ·  {row.UpdatedAt.LocalDateTime:g}",20,8,width-40,29,10,true);
            LabelFor(detail,$"≈ {row.TokenCount} tokens  ·  {row.Input:N0} in  ·  {row.Output:N0} out",20,37,width-40,29,10,true,Teal);
            LabelFor(detail,Counts(row),20,67,width-40,30,10,false,Muted);
            if (row.Ms > 0 || row.Failed > 0)
                LabelFor(detail,Timing(row),20,96,width-40,29,10,false,Muted);
        }
    }

    static string Counts(UsageTotals usage) =>
        $"Requests  {usage.Requests:N0}     ·     Model calls  {usage.Calls:N0}     ·     {usage.Amount}";

    static string Timing(UsageTotals usage) =>
        $"Time in model calls  {usage.Ms:N0} ms     ·     Failed calls  {usage.Failed:N0}";

    Surface SummaryCard(int width, string title, UsageTotals usage, bool current) {
        var card = Card(width,usage.Ms > 0 || usage.Failed > 0 ? 178 : 151);
        if (current) card.BackColor = Mist;
        LabelFor(card,title,20,10,width-181,32,12,true);
        LabelFor(card,$"≈ {usage.TokenCount} tokens",20,43,width-181,37,16,true,Teal);
        LabelFor(card,$"Input  {usage.Input:N0}     ·     Output  {usage.Output:N0}",20,81,width-40,26,10,false,Muted);
        LabelFor(card,Counts(usage),20,108,width-40,27,10,true);
        if (usage.Ms > 0 || usage.Failed > 0)
            LabelFor(card,Timing(usage),20,136,width-40,27,10,false,Muted);
        return card;
    }
}
