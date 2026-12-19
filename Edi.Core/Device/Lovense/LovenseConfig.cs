using Edi.Core.Services;
using PropertyChanged;

namespace Edi.Core.Device.Lovense;

[UserConfig]
[AddINotifyPropertyChangedInterface]
public sealed class LovenseConfig
{
    public bool Enabled { get; set; } = true;
    public int DiscoverySeconds { get; set; } = 6;
    public int ReconnectSeconds { get; set; } = 20;
    public int CommandIntervalMilliseconds { get; set; } = 60;
    public int PositionCommandIntervalMilliseconds { get; set; } = 100;
}
