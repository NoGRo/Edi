using System.Diagnostics;
using Edi.Core.Funscript.Command;
using Edi.Core.Funscript.FileJson;
using Edi.Core.Gallery.Funscript;
using Microsoft.Extensions.Logging;

namespace Edi.Core.Device.Lovense;

internal sealed class LovenseDevice : DeviceBase<FunscriptRepository, FunscriptGallery>
{
    // Solace Pro keeps moving for a limited time after a position command.
    private const int PositionRefreshMilliseconds = 200;
    private const int SolaceMaximumStrokesPerMinute = 280;
    private readonly ILovensePlaybackTransport ble;
    private readonly LovenseToy toy;
    private readonly LovenseConfig config;
    private readonly LovenseCommand command;
    private readonly bool controlsDepth;
    private volatile bool retired;

    internal LovenseDevice(ILovensePlaybackTransport ble, LovenseToy toy, LovenseModel model,
        LovenseCommand command, LovenseConfig config, FunscriptRepository repository, ILogger logger)
        : base(repository, logger)
    {
        this.ble = ble;
        this.toy = toy;
        this.config = config;
        this.command = command;
        controlsDepth = command == LovenseCommand.Thrusting && model.Commands.Contains(LovenseCommand.Depth);
        Name = $"Lovense {model.Name}" + (model.Commands.Length > 1 ? $" {command}" : "");
    }

    public override bool IsReady
    {
        get => !retired && ble.IsConnected(toy.Id);
        set { }
    }

    private string VariantName => command switch
    {
        LovenseCommand.Vibrate1 or LovenseCommand.Vibrate2 or LovenseCommand.Vibrate3 => "Vibrate",
        LovenseCommand.Thrusting => "Thrust",
        _ => command.ToString()
    };

    public override string DefaultVariant() =>
        Variants.FirstOrDefault(x => x.Contains(command.ToString(), StringComparison.OrdinalIgnoreCase))
        ?? Variants.FirstOrDefault(x => x.Contains(VariantName, StringComparison.OrdinalIgnoreCase))
        ?? base.DefaultVariant();

    public override Task PlayGallery(FunscriptGallery gallery, long seek = 0) =>
        PlayGallery(gallery, seek, playCancelTokenSource.Token);

    protected override async Task PlayGallery(FunscriptGallery gallery, long seek, CancellationToken token)
    {
        if (!IsReady)
            return;

        var commands = SelectCommands(gallery, command);
        if (commands == null || commands.Count == 0)
        {
            await ble.Send(toy.Id, command, 0, token);
            return;
        }

        seek = gallery.Loop && gallery.Duration > 0
            ? (seek % gallery.Duration + gallery.Duration) % gallery.Duration
            : Math.Max(0, seek);
        var clock = Stopwatch.StartNew();
        var strokes = controlsDepth ? DescribeStrokes(commands) : null;
        var index = 0;
        var previous = -1;
        var previousDepth = 0;
        long lastPositionTime = -PositionRefreshMilliseconds;
        var interval = command == LovenseCommand.Position
            ? Math.Clamp(config.PositionCommandIntervalMilliseconds, 30, PositionRefreshMilliseconds)
            : Math.Clamp(config.CommandIntervalMilliseconds, 30, 1000);
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(interval));
        do
        {
            token.ThrowIfCancellationRequested();
            var time = seek + clock.ElapsedMilliseconds;
            if (time >= gallery.Duration)
                return;

            while (index < commands.Count - 1 && commands[index].AbsoluteTime <= time)
                index++;

            var (value, depth) = controlsDepth
                ? GetSolaceLevels(strokes[index], Min, Max)
                : (GetLevel(command, commands[index], time, Min, Max), 0);
            if (depth > 0 && depth != previousDepth)
            {
                if (!await ble.Send(toy.Id, LovenseCommand.Depth, depth, token))
                    continue;
                previousDepth = depth;
                previous = -1; // Reapply thrusting after configuring depth.
                var now = seek + clock.ElapsedMilliseconds;
                if (now >= gallery.Duration)
                    return;
                while (index < commands.Count - 1 && commands[index].AbsoluteTime <= now)
                    index++;
                var current = GetSolaceLevels(strokes[index], Min, Max);
                if (current.Depth > 0 && current.Depth != depth)
                    continue;
                value = current.Speed;
            }

            var refreshPosition = command == LovenseCommand.Position && value > 0
                && time - lastPositionTime >= PositionRefreshMilliseconds;
            if (value != previous || refreshPosition)
            {
                if (await ble.Send(toy.Id, command, value, token))
                {
                    previous = value;
                    lastPositionTime = time;
                    if (controlsDepth && value == 0)
                        previousDepth = 0;
                }
            }
        } while (IsReady && await timer.WaitForNextTickAsync(token));
    }

    public override Task StopGallery() => retired ? Task.CompletedTask : ble.Send(toy.Id, command, 0);

    internal async Task Retire()
    {
        retired = true;
        await Stop();
        await ble.Send(toy.Id, command, 0);
    }

    internal static List<CmdLinear> SelectCommands(FunscriptGallery gallery, LovenseCommand command)
    {
        var axis = command switch
        {
            LovenseCommand.Vibrate or LovenseCommand.Vibrate1 or LovenseCommand.Vibrate2 or LovenseCommand.Vibrate3 => Axis.Vibrate,
            LovenseCommand.Rotate => Axis.Rotate,
            LovenseCommand.Pump or LovenseCommand.Suction => Axis.Suction,
            LovenseCommand.Thrusting or LovenseCommand.Depth or LovenseCommand.Position => Axis.Surge,
            _ => Axis.Default
        };
        return gallery.AxesCommands.GetValueOrDefault(axis) ?? gallery.AxesCommands.GetValueOrDefault(Axis.Default);
    }

    internal static int GetLevel(LovenseCommand command, CmdLinear segment, long time, int min, int max)
    {
        min = Math.Clamp(min, 0, 100);
        max = Math.Clamp(max, min, 100);
        if (min == max)
            return 0;

        double percent = command switch
        {
            LovenseCommand.Thrusting => segment.Millis <= 0 ? 0
                : Math.Clamp(Math.Abs(segment.Value - segment.InitialValue) * 100_000d / segment.Millis / CmdLinear.SpeedLimit, 0, 100),
            LovenseCommand.Rotate => Math.Clamp(segment.Speed * 100d / CmdLinear.SpeedLimit, 0, 100),
            _ => segment.Millis <= 0 ? segment.Value : segment.GetValueInTime(time - segment.AbsoluteTime + segment.Millis)
        };
        if (command is LovenseCommand.Rotate or LovenseCommand.Thrusting && percent == 0)
            return 0;

        var limit = command switch
        {
            LovenseCommand.Pump or LovenseCommand.Depth => 3,
            LovenseCommand.Position => 100,
            _ => 20
        };
        var level = (int)Math.Round((min + (max - min) * Math.Clamp(percent, 0, 100) / 100) * limit / 100,
            MidpointRounding.AwayFromZero);
        // The Solace Pro position function accepts 1–100; stopping is a separate command.
        return command is LovenseCommand.Position or LovenseCommand.Thrusting ? Math.Max(1, level) : level;
    }

    // A stroke may contain many intermediate script actions. Use the entire excursion
    // between direction changes to choose one depth and tempo, rather than the current position.
    internal static (double Travel, long Duration)[] DescribeStrokes(IReadOnlyList<CmdLinear> commands)
    {
        var strokes = new (double Travel, long Duration)[commands.Count];
        for (var first = 0; first < commands.Count;)
        {
            var start = commands[first];
            if (start.Millis <= 0 || start.Value == start.InitialValue)
            {
                first++;
                continue;
            }

            var last = first;
            while (last + 1 < commands.Count
                && commands[last + 1].Millis > 0
                && commands[last + 1].Value != commands[last + 1].InitialValue
                && commands[last + 1].Direction == start.Direction)
                last++;

            var travel = Math.Abs(commands[last].Value - start.InitialValue);
            var duration = commands[last].AbsoluteTime - start.AbsoluteTime + start.Millis;
            for (; first <= last; first++)
                strokes[first] = (travel, duration);
        }
        return strokes;
    }

    internal static (int Speed, int Depth) GetSolaceLevels((double Travel, long Duration) stroke, int min, int max)
    {
        var range = Math.Clamp(max, 0, 100) - Math.Clamp(min, 0, 100);
        if (range <= 0 || stroke.Travel <= 0 || stroke.Duration <= 0)
            return (0, 0);

        // Solace has three stroke lengths and a 0–20 speed setting. Its hardware
        // determines direction and phase, so this approximates the script's excursion and cadence.
        var depth = (int)Math.Round(stroke.Travel * range * 3 / 10_000, MidpointRounding.AwayFromZero);
        var speed = (int)Math.Round(20 * 60_000d / (stroke.Duration * SolaceMaximumStrokesPerMinute), MidpointRounding.AwayFromZero);
        return (Math.Clamp(speed, 1, 20), Math.Clamp(depth, 1, 3));
    }
}
