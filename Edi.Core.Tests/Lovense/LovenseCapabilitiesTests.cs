using Edi.Core.Device.Lovense;
using Edi.Core.Funscript.Command;
using Edi.Core.Funscript.FileJson;
using Edi.Core.Gallery.Funscript;

namespace Edi.Core.Tests.Lovense;

public class LovenseCapabilitiesTests
{
    [Theory]
    [InlineData("n", "Gemini", "Vibrate1,Vibrate2")]
    [InlineData("u", "Lapis", "Vibrate1,Vibrate2,Vibrate3")]
    [InlineData("s", "Lush 4", "Vibrate")]
    [InlineData("c", "Nora", "Vibrate,Rotate")]
    [InlineData("b", "Max2", "Vibrate,Pump")]
    [InlineData("h", "Solace", "Thrusting,Depth")]
    [InlineData("ba", "Solace Pro", "Position")]
    [InlineData("ea", "Gravity", "Vibrate,Thrusting")]
    [InlineData("ei", "Flexer", "Vibrate,Fingering")]
    [InlineData("qb", "Fizz", "Vibrate,Suction")]
    [InlineData("ez", "Gush2", "Oscillate")]
    [InlineData("oc", "Osci3", "Vibrate,Oscillate")]
    [InlineData("oc", "LVS-oc", "Vibrate")]
    public void ResolvesOnlySupportedIndependentFunctions(string symbol, string name, string expected)
    {
        var model = LovenseCapabilities.Find(symbol, name);
        Assert.NotNull(model);
        Assert.Equal(expected, string.Join(',', model.Commands));
    }

    [Fact]
    public void UnknownModelHasNoAssumedCommands()
        => Assert.Null(LovenseCapabilities.Find("unknown", "Unknown"));

    [Fact]
    public void SolaceUsesOnePlaybackActuatorForSpeedAndDepth()
    {
        var model = LovenseCapabilities.Find("h", "Solace");
        Assert.Contains(LovenseCommand.Depth, model.Commands);
        Assert.Equal([LovenseCommand.Thrusting], model.PlaybackCommands);
        Assert.Equal([LovenseCommand.Position], LovenseCapabilities.Find("ba", "Solace Pro").PlaybackCommands);
    }

    [Fact]
    public void MapsVibrationUsingCurrentSegmentAndConfiguredRange()
    {
        var segment = new CmdLinear { AbsoluteTime = 1000, Millis = 1000, InitialValue = 0, Value = 100 };
        Assert.Equal(0, LovenseDevice.GetLevel(LovenseCommand.Vibrate1, segment, 0, 0, 100));
        Assert.Equal(5, LovenseDevice.GetLevel(LovenseCommand.Vibrate1, segment, 500, 0, 50));
        Assert.Equal(20, LovenseDevice.GetLevel(LovenseCommand.Vibrate2, segment, 1000, 0, 100));
        Assert.Equal(0, LovenseDevice.GetLevel(LovenseCommand.Vibrate2, segment, 1000, 50, 50));
        Assert.Equal(3, LovenseDevice.GetLevel(LovenseCommand.Pump, segment, 1000, 0, 100));
        Assert.Equal(100, LovenseDevice.GetLevel(LovenseCommand.Position, segment, 1000, 0, 100));
        Assert.Equal(1, LovenseDevice.GetLevel(LovenseCommand.Position, segment, 0, 0, 100));
        Assert.Equal(5, LovenseDevice.GetLevel(LovenseCommand.Thrusting, segment, 500, 0, 100));
    }

    [Fact]
    public void SelectsMatchingAxisBeforeDefaultAndLeavesUnrelatedAxesAlone()
    {
        var gallery = new FunscriptGallery();
        gallery.AxesCommands[Axis.Default] = [new()];
        gallery.AxesCommands[Axis.Vibrate] = [new()];
        Assert.Same(gallery.AxesCommands[Axis.Vibrate], LovenseDevice.SelectCommands(gallery, LovenseCommand.Vibrate2));
        Assert.Same(gallery.AxesCommands[Axis.Default], LovenseDevice.SelectCommands(gallery, LovenseCommand.Position));
        gallery.AxesCommands.Remove(Axis.Default);
        Assert.Null(LovenseDevice.SelectCommands(gallery, LovenseCommand.Suction));
    }

    [Fact]
    public void PositionIsInterpolatedAtTheCurrentScriptTimeAndRange()
    {
        var commands = new ScriptBuilder();
        commands.AddCommandMillis(0, 0);
        commands.AddCommandMillis(1000, 100);
        commands.AddCommandMillis(1000, 0);
        var segments = commands.Generate();

        Assert.Equal(35, LovenseDevice.GetLevel(LovenseCommand.Position, segments[1], 250, 20, 80));
        Assert.Equal(65, LovenseDevice.GetLevel(LovenseCommand.Position, segments[1], 750, 20, 80));
        Assert.Equal(65, LovenseDevice.GetLevel(LovenseCommand.Position, segments[2], 1250, 20, 80));
        Assert.Equal(35, LovenseDevice.GetLevel(LovenseCommand.Position, segments[2], 1750, 20, 80));
    }

    [Fact]
    public void SolaceUsesFullExcursionsBetweenReversalsAndStopsDuringHolds()
    {
        var builder = new ScriptBuilder();
        builder.AddCommandMillis(0, 0);
        builder.AddCommandMillis(250, 20);
        builder.AddCommandMillis(250, 60);
        builder.AddCommandMillis(200, 60);
        builder.AddCommandMillis(200, 30);
        builder.AddCommandMillis(300, 0);
        var strokes = LovenseDevice.DescribeStrokes(builder.Generate());

        Assert.Equal((60d, 500L), strokes[1]);
        Assert.Equal(strokes[1], strokes[2]);
        Assert.Equal((0d, 0L), strokes[3]);
        Assert.Equal((60d, 500L), strokes[4]);
        Assert.Equal(strokes[4], strokes[5]);
        Assert.Equal((9, 2), LovenseDevice.GetSolaceLevels(strokes[1], 0, 100));
        Assert.Equal((9, 1), LovenseDevice.GetSolaceLevels(strokes[1], 20, 70));
        Assert.Equal((0, 0), LovenseDevice.GetSolaceLevels(strokes[3], 20, 70));
        Assert.Equal((0, 0), LovenseDevice.GetSolaceLevels(strokes[1], 50, 50));
    }

    [Fact]
    public void SpeedOnlyStrokersStopOnHoldsButKeepSlowMotion()
    {
        var slow = new CmdLinear { Millis = 3000, InitialValue = 10, Value = 11 };
        var hold = new CmdLinear { Millis = 3000, InitialValue = 10, Value = 10 };
        Assert.Equal(1, LovenseDevice.GetLevel(LovenseCommand.Thrusting, slow, 1000, 0, 100));
        Assert.Equal(0, LovenseDevice.GetLevel(LovenseCommand.Thrusting, hold, 1000, 20, 100));
    }
}
