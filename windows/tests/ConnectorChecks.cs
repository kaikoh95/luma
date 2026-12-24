using System.IO.Pipes;
using System.Text;
using Luma;

// The checks of the door and the press on Windows. The pipes exist on Windows alone, so their part says
// 'not run' on any other system, and that is no pass.
static class ConnectorChecks {
    static void Check(bool valid, string reason) {
        if (!valid) throw new Exception(reason);
    }

    sealed class Fake(PressCard card) : IPressHub {
        public readonly List<string> Lines = [];
        public bool Ready => true;
        public Task<PressCard> Card(string handoff) =>
            handoff == card.Handoff ? Task.FromResult(card) : throw new IOException();
        public void Press(PressCard pressed, bool approve) =>
            Lines.Add(Encoding.UTF8.GetString(PressPrompt.Line(pressed, approve)));
    }

    public static void Run() {
        Prompt().GetAwaiter().GetResult();
        if (!OperatingSystem.IsWindows()) {
            Console.WriteLine("Connector pipe checks: not run, they need Windows.");
            return;
        }
        Chain();
        Pipes().GetAwaiter().GetResult();
        Console.WriteLine("Connector checks passed.");
    }

    static async Task Prompt() {
        const string id = "hand_fixture01";
        var card = new PressCard(id, "digest", "Run a task", "Fixture agent", [new("Goal", "Say hello")], ["sha"]);
        var hub = new Fake(card);
        var prompt = new PressPrompt(hub, () => 0) { Watch = _ => new MemoryStream() };

        // A prompt that is closed is a decline: nothing is sent.
        prompt.Ask = _ => Task.FromResult(PressPrompt.Choice.Approve);
        prompt.Authenticate = (_, _) => Task.FromResult(false);
        Check(await prompt.Open(id) == PressPrompt.Outcome.Cancelled && hub.Lines.Count == 0,
            "A closed prompt of Windows sent a press.");
        prompt.Ask = _ => Task.FromResult(PressPrompt.Choice.Cancel);
        prompt.Authenticate = (_, _) => Task.FromResult(true);
        Check(await prompt.Open(id) == PressPrompt.Outcome.Cancelled && hub.Lines.Count == 0,
            "A closed card sent a press.");

        // An unknown handoff is unavailable, and so is a name that is no handoff.
        prompt.Ask = _ => Task.FromResult(PressPrompt.Choice.Approve);
        Check(await prompt.Open("hand_unknown01") == PressPrompt.Outcome.Unavailable &&
            await prompt.Open("card/../state") == PressPrompt.Outcome.Unavailable && hub.Lines.Count == 0,
            "An unknown handoff was opened.");

        string reason = "";
        prompt.Authenticate = (asked, _) => {
            reason = asked;
            return Task.FromResult(true);
        };
        Check(await prompt.Open(id) == PressPrompt.Outcome.Sent &&
            reason == "Approve \"Run a task\" for Fixture agent" && hub.Lines.Single() ==
            "{\"type\":\"press\",\"handoff\":\"hand_fixture01\",\"digest\":\"digest\"," +
            "\"decision\":\"approve\",\"shown\":[\"sha\"]}\n", "Wrong line of a press.");
    }

    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    static void Chain() {
        var seen = new Dictionary<uint, Connector.Seen> {
            [10] = new(10, @"C:\agent.exe", 300, 20),
            [20] = new(20, @"C:\shell.exe", 200, 30),
            // Began after its child: another program under a reused PID.
            [30] = new(30, @"C:\late.exe", 400, 40)
        };
        (Connector.Found, Connector.Seen) Look(uint pid) {
            if (pid == 99) return (Connector.Found.Hidden, default);
            return seen.TryGetValue(pid, out var one) ? (Connector.Found.Yes, one) : (Connector.Found.Gone, default);
        }

        var (chain, whole) = Connector.Follow(10, Look);
        Check(whole && chain.Select(one => one.Pid).SequenceEqual(new uint[] { 10, 20 }), "A reused PID was a parent.");
        string line = Connector.Line("S-1-5-21-1", chain, whole)!;
        Check(line.StartsWith("{\"v\":1,\"peer\":{\"pid\":10,\"uid\":\"S-1-5-21-1\",") &&
            line.EndsWith("\"whole\":true}}") && !line.Contains('\n'), "Wrong peer line.");
        seen[30] = new(30, @"C:\early.exe", 100, 0);
        (chain, whole) = Connector.Follow(10, Look);
        Check(whole && chain.Count == 3, "A chain with no parent left was not whole.");
        seen[30] = new(30, @"C:\early.exe", 100, 99);
        (chain, whole) = Connector.Follow(10, Look);
        Check(!whole && chain.Count == 3, "A chain that could not be followed was whole.");
    }

    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    static async Task Pipes() {
        using var connector = Connector.Open() ?? throw new Exception("No door.");
        // A second handle on the name fails.
        using (var second = Connector.Instance(connector.DoorName, true))
            Check(second == null, "A second first instance of the door was made.");
        using (var second = Connector.Instance(connector.HubName, true))
            Check(second == null, "A second first instance of the hub's pipe was made.");

        // A remote name fails, in the mode of the launcher and at the pipe itself.
        string name = connector.DoorName[@"\\.\pipe\".Length..];
        Check(await Connector.Dial(@"\\" + Environment.MachineName + @"\pipe\" + name) == 1,
            "A remote name was dialled.");
        bool refused = false;
        try {
            using var remote = new NamedPipeClientStream(Environment.MachineName, name, PipeDirection.InOut);
            await remote.ConnectAsync(1000);
        } catch (Exception e) when (e is IOException or TimeoutException or UnauthorizedAccessException) {
            refused = true;
        }
        Check(refused, "A remote client reached the door.");

        // A running process is seen with its path and the time it began.
        var (found, self) = Connector.Look((uint)Environment.ProcessId);
        Check(found == Connector.Found.Yes && self.Path.Length > 0 && self.Began > 0, "This process was not seen.");
    }
}
