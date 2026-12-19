using System.Runtime.InteropServices;
using Edi.Core.Device.Interfaces;
using Edi.Core.Gallery;
using Edi.Core.Gallery.Funscript;
using Edi.Core.Services;
using Microsoft.Extensions.Logging;

namespace Edi.Core.Device.Lovense;

public sealed class LovenseProvider : IDeviceProvider, IAsyncDisposable, IDisposable
{
    private readonly RepositoryManager repositoryManager;
    private readonly DeviceCollector collector;
    private readonly ILogger logger;
    private readonly LovenseBle ble;
    private readonly SemaphoreSlim lifecycle = new(1, 1);
    private readonly Dictionary<string, LovenseDevice[]> devices = new();
    private CancellationTokenSource cancellation;
    private Task worker = Task.CompletedTask;
    private Task initialScan = Task.CompletedTask;
    private int disposed;

    public LovenseProvider(RepositoryManager repositoryManager, ConfigurationManager configuration,
        DeviceCollector collector, ILogger<LovenseProvider> logger)
    {
        this.repositoryManager = repositoryManager;
        this.collector = collector;
        this.logger = logger;
        Config = configuration.Get<LovenseConfig>();
        ble = new LovenseBle(logger);
    }

    public LovenseConfig Config { get; }

    public async Task Init()
    {
        if (!Config.Enabled || !OperatingSystem.IsWindowsVersionAtLeast(10)
            || RuntimeInformation.ProcessArchitecture != Architecture.X64)
            return;

        Task started;
        await lifecycle.WaitAsync();
        try
        {
            ObjectDisposedException.ThrowIf(Volatile.Read(ref disposed) != 0, this);
            if (worker.IsCompleted)
            {
                cancellation?.Dispose();
                cancellation = new CancellationTokenSource();
                var firstPass = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                var token = cancellation.Token;
                initialScan = firstPass.Task;
                worker = Task.Run(() => Run(firstPass, token));
            }
            started = initialScan;
        }
        finally
        {
            lifecycle.Release();
        }
        await started;
    }

    public async Task Disconnect()
    {
        await lifecycle.WaitAsync().ConfigureAwait(false);
        try
        {
            cancellation?.Cancel();
            await worker.ConfigureAwait(false);
            cancellation?.Dispose();
            cancellation = null;
        }
        finally
        {
            lifecycle.Release();
        }
    }

    public async Task Refresh()
    {
        await Disconnect();
        await Init();
    }

    private async Task Run(TaskCompletionSource firstPass, CancellationToken token)
    {
        var known = new Dictionary<string, LovenseToy>();
        try
        {
            var repository = await repositoryManager.GetRepositoryAsync<FunscriptRepository>();
            while (Config.Enabled && !token.IsCancellationRequested)
            {
                try
                {
                    foreach (var id in devices.Keys.Where(id => !ble.IsConnected(id)).ToArray())
                        await Unload(id);

                    var bluetoothAvailable = devices.Count > 0 || await ble.CheckBluetooth(token);
                    if (devices.Count == 0 && bluetoothAvailable)
                    {
                        var discovered = await ble.Scan(TimeSpan.FromSeconds(Math.Clamp(Config.DiscoverySeconds, 1, 30)), token);
                        known.Clear();
                        foreach (var toy in discovered)
                            known[toy.Id] = toy;
                    }

                    if (bluetoothAvailable)
                    {
                        foreach (var toy in known.Values.Where(toy => !devices.ContainsKey(toy.Id)).ToArray())
                            await Connect(toy, repository, token);
                    }
                }
                catch (Exception ex) when (ex is DllNotFoundException or BadImageFormatException or EntryPointNotFoundException)
                {
                    logger.LogWarning(ex, "The Lovense Windows BLE SDK could not be loaded.");
                    return;
                }
                catch (Exception ex) when (!token.IsCancellationRequested)
                {
                    logger.LogWarning(ex, "Lovense Bluetooth discovery failed. Retrying.");
                }
                finally
                {
                    firstPass.TrySetResult();
                }
                await Task.Delay(TimeSpan.FromSeconds(Math.Clamp(Config.ReconnectSeconds, 5, 300)), token);
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Lovense Bluetooth provider stopped.");
        }
        finally
        {
            firstPass.TrySetResult();
            foreach (var id in devices.Keys.ToArray())
                await Unload(id);
            ble.DisconnectAll();
        }
    }

    private async Task Connect(LovenseToy toy, FunscriptRepository repository, CancellationToken token)
    {
        var model = LovenseCapabilities.Find(toy.Symbol, toy.Name);
        if (model == null || !model.PlaybackCommands.Any())
        {
            logger.LogWarning("No supported Lovense functions for {Name} (symbol: {Symbol})", toy.Name, toy.Symbol);
            return;
        }

        try
        {
            if (!await ble.Connect(toy, token))
                return;
            token.ThrowIfCancellationRequested();
            var loaded = model.PlaybackCommands.Select(command => new LovenseDevice(ble, toy, model, command, Config, repository, logger)).ToArray();
            devices.Add(toy.Id, loaded);
            foreach (var device in loaded)
            {
                collector.LoadDevice(device);
                logger.LogInformation("Lovense loaded {Device}", device.Name);
            }
            await ble.Send(toy.Id, LovenseCommand.GetBattery, 0, token);
        }
        catch (Exception ex) when (!token.IsCancellationRequested)
        {
            logger.LogWarning(ex, "Failed to connect Lovense {Device}", toy.Name);
            await Unload(toy.Id);
            ble.Disconnect(toy.Id);
        }
    }

    private async Task Unload(string id)
    {
        if (!devices.Remove(id, out var loaded))
            return;
        foreach (var device in loaded)
        {
            try
            {
                await device.Retire();
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Could not stop Lovense {Device}", device.Name);
            }
            collector.UnloadDevice(device);
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0)
            return;
        await Disconnect().ConfigureAwait(false);
        ble.Dispose();
    }

    public void Dispose() => DisposeAsync().AsTask().GetAwaiter().GetResult();
}
