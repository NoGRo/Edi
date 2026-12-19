using System.Threading.Channels;
using Edi.Core.Device.Lovense;
using Edi.Core.Funscript.Command;
using Edi.Core.Gallery.Funscript;
using Edi.Core.Tests.Support;
using Microsoft.Extensions.Logging.Abstractions;

namespace Edi.Core.Tests.Lovense;

public class LovensePlaybackTests
{
    [Fact]
    public async Task SolaceProSeeksToTheInterpolatedPositionAndStops()
    {
        await using var rig = await PlayerTestRig.CreateAsync(false);
        var transport = new RecordingTransport();
        var device = CreateDevice(transport, rig.Funscripts, "ba", "Solace Pro", LovenseCommand.Position);
        var playback = device.PlayGallery("scene", 250);
        try
        {
            var first = await transport.Read();
            Assert.Equal(LovenseCommand.Position, first.Command);
            Assert.InRange(first.Value, 50, 60);
        }
        finally
        {
            await device.Stop();
            await playback;
        }

        Assert.Equal((LovenseCommand.Position, 0), transport.LastCommand);
    }

    [Fact]
    public async Task SolaceProRefreshesAStationaryTargetWhilePlaying()
    {
        await using var rig = await PlayerTestRig.CreateAsync(false);
        var gallery = rig.Funscripts.Get("scene", "default");
        gallery.Commands = BuildCommands((0, 60), (2000, 60));
        var transport = new RecordingTransport();
        var device = CreateDevice(transport, rig.Funscripts, "ba", "Solace Pro", LovenseCommand.Position);
        var playback = device.PlayGallery("scene", 400);
        try
        {
            Assert.Equal((LovenseCommand.Position, 60), await transport.Read());
            Assert.Equal((LovenseCommand.Position, 60), await transport.Read());
        }
        finally
        {
            await device.Stop();
            await playback;
        }

        Assert.Equal((LovenseCommand.Position, 0), transport.LastCommand);
    }

    [Fact]
    public async Task SolaceChangesDepthBeforeReapplyingSpeedAndStopsDuringAHold()
    {
        await using var rig = await PlayerTestRig.CreateAsync(false);
        var gallery = rig.Funscripts.Get("scene", "default");
        gallery.Commands = BuildCommands((0, 75), (500, 100), (1000, 25), (2000, 25));
        var transport = new RecordingTransport();
        var device = CreateDevice(transport, rig.Funscripts, "h", "Solace", LovenseCommand.Thrusting);
        var playback = device.PlayGallery("scene", 200);
        try
        {
            Assert.Equal((LovenseCommand.Depth, 1), await transport.Read());
            Assert.Equal((LovenseCommand.Thrusting, 9), await transport.Read());
            Assert.Equal((LovenseCommand.Depth, 2), await transport.Read());
            Assert.Equal((LovenseCommand.Thrusting, 9), await transport.Read());
            Assert.Equal((LovenseCommand.Thrusting, 0), await transport.Read());
        }
        finally
        {
            await device.Stop();
            await playback;
        }

        Assert.Equal((LovenseCommand.Thrusting, 0), transport.LastCommand);
    }

    [Fact]
    public async Task SolaceDoesNotStartThrustingAfterAStopWhileDepthIsPending()
    {
        await using var rig = await PlayerTestRig.CreateAsync(false);
        var depthAcknowledgement = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var transport = new RecordingTransport { DepthAcknowledgement = depthAcknowledgement };
        var device = CreateDevice(transport, rig.Funscripts, "h", "Solace", LovenseCommand.Thrusting);
        var playback = device.PlayGallery("scene", 100);
        try
        {
            Assert.Equal((LovenseCommand.Depth, 3), await transport.Read());
            await device.Stop();
            Assert.Equal((LovenseCommand.Thrusting, 0), await transport.Read());
        }
        finally
        {
            depthAcknowledgement.TrySetResult(true);
            await device.Stop();
            await playback;
        }

        Assert.DoesNotContain(transport.RemainingCommands(), c => c.Command == LovenseCommand.Thrusting && c.Value > 0);
    }

    private static LovenseDevice CreateDevice(RecordingTransport transport, FunscriptRepository repository,
        string symbol, string modelName, LovenseCommand command)
    {
        var model = LovenseCapabilities.Find(symbol, modelName);
        return new LovenseDevice(transport, new LovenseToy("test", modelName, symbol), model, command,
            new LovenseConfig(), repository, NullLogger.Instance) { SelectedVariant = "default" };
    }

    private static List<CmdLinear> BuildCommands(params (int Time, int Position)[] points)
    {
        var builder = new ScriptBuilder();
        foreach (var (time, position) in points)
            builder.AddCommandMillis(time - builder.TotalTime, position);
        return builder.Generate();
    }

    private sealed class RecordingTransport : ILovensePlaybackTransport
    {
        private readonly Channel<(LovenseCommand Command, int Value)> commands = Channel.CreateUnbounded<(LovenseCommand, int)>();
        public (LovenseCommand Command, int Value) LastCommand { get; private set; }
        public TaskCompletionSource<bool>? DepthAcknowledgement { get; init; }

        public bool IsConnected(string id) => true;

        public Task<bool> Send(string id, LovenseCommand command, int value, CancellationToken token = default)
        {
            token.ThrowIfCancellationRequested();
            LastCommand = (command, value);
            commands.Writer.TryWrite(LastCommand);
            return command == LovenseCommand.Depth && DepthAcknowledgement != null
                ? DepthAcknowledgement.Task : Task.FromResult(true);
        }

        public Task<(LovenseCommand Command, int Value)> Read() => commands.Reader
            .ReadAsync(TestContext.Current.CancellationToken).AsTask()
            .WaitAsync(TimeSpan.FromSeconds(3), TestContext.Current.CancellationToken);

        public IEnumerable<(LovenseCommand Command, int Value)> RemainingCommands()
        {
            while (commands.Reader.TryRead(out var command))
                yield return command;
        }
    }
}
