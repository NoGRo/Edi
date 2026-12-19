using System.Text.RegularExpressions;

namespace Edi.Core.Device.Lovense;

// Numeric values are the Windows BLE SDK's LovenseCommandType enum.
internal enum LovenseCommand
{
    Vibrate = 0, Vibrate1 = 1, Vibrate2 = 2, Vibrate3 = 3,
    Rotate = 4, Pump = 5, Thrusting = 6, Fingering = 7,
    Suction = 8, Depth = 9, Position = 10, Oscillate = 11, GetBattery = 12
}

internal sealed record LovenseModel(string Name, LovenseCommand[] Commands)
{
    // Depth configures thrusting and is not a separate playback actuator.
    internal IEnumerable<LovenseCommand> PlaybackCommands => Commands.Where(c => c != LovenseCommand.Depth);
}

internal static class LovenseCapabilities
{
    private static readonly Dictionary<string, LovenseCommand> CommandKeys = new()
    {
        ["v"] = LovenseCommand.Vibrate, ["v1"] = LovenseCommand.Vibrate1,
        ["v2"] = LovenseCommand.Vibrate2, ["v3"] = LovenseCommand.Vibrate3,
        ["r"] = LovenseCommand.Rotate, ["p"] = LovenseCommand.Pump,
        ["t"] = LovenseCommand.Thrusting, ["f"] = LovenseCommand.Fingering,
        ["s"] = LovenseCommand.Suction, ["d"] = LovenseCommand.Depth,
        ["pos"] = LovenseCommand.Position, ["o"] = LovenseCommand.Oscillate
    };

    private static readonly Lazy<Dictionary<string, List<LovenseModel>>> Models = new(Load);

    internal static LovenseModel Find(string symbol, string advertisedName)
    {
        if (!Models.Value.TryGetValue(symbol, out var candidates))
            return null;

        var name = Normalize(advertisedName);
        var matching = candidates.OrderByDescending(x => x.Name.Length)
            .FirstOrDefault(x => name.Contains(Normalize(x.Name), StringComparison.Ordinal));
        if (matching != null)
            return matching;

        // Some generations share an advertising symbol. Use their common functions
        // until the name identifies a specific generation.
        return new LovenseModel(candidates[0].Name,
            candidates.Skip(1).Aggregate(candidates[0].Commands,
                (commands, model) => commands.Intersect(model.Commands).ToArray()));
    }

    private static string Normalize(string name) =>
        new((name ?? "").Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());

    private static Dictionary<string, List<LovenseModel>> Load()
    {
        using var stream = typeof(LovenseCapabilities).Assembly.GetManifestResourceStream(
            "Edi.Core.Device.Lovense.LovenseToySupportConfig.csv");
        using var reader = new StreamReader(stream);
        var models = new Dictionary<string, List<LovenseModel>>(StringComparer.OrdinalIgnoreCase);
        while (reader.ReadLine() is { } line)
        {
            // The vendor CSV includes both quoted and unquoted JSON fields.
            var row = Regex.Match(line.Replace("\"\"", "\""),
                "^\\d+,\"?\\[(?<symbols>[^\\]]+)\\]\"?,[^,]+,(?<name>[^,]+),.*?(?<functions>\\{.*\\})");
            if (!row.Success)
                continue;

            var commands = Regex.Matches(row.Groups["functions"].Value, "\"([a-z0-9]+)\"\\s*:\\s*true")
                .Select(match => match.Groups[1].Value).Where(CommandKeys.ContainsKey)
                .Select(key => CommandKeys[key]).ToList();

            // Individual motors must not compete with the command controlling all motors.
            if (commands.Any(x => x is LovenseCommand.Vibrate1 or LovenseCommand.Vibrate2 or LovenseCommand.Vibrate3))
                commands.Remove(LovenseCommand.Vibrate);
            // Solace Pro supports direct position control; its speed mode is an alternative.
            if (commands.Contains(LovenseCommand.Position))
                commands.Remove(LovenseCommand.Thrusting);

            var model = new LovenseModel(row.Groups["name"].Value, commands.Order().ToArray());
            foreach (var symbol in row.Groups["symbols"].Value.Split(','))
            {
                var key = symbol.Trim(' ', '"');
                if (!models.TryGetValue(key, out var candidates))
                    models[key] = candidates = new();
                candidates.Add(model);
            }
        }
        return models;
    }
}
