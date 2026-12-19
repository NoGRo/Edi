using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Logging;

namespace Edi.Core.Device.Lovense;

internal sealed record LovenseToy(string Id, string Name, string Symbol);

internal interface ILovensePlaybackTransport
{
    bool IsConnected(string id);
    Task<bool> Send(string id, LovenseCommand command, int value, CancellationToken token = default);
}

internal sealed class LovenseBle(ILogger logger) : ILovensePlaybackTransport, IDisposable
{
    private readonly object nativeLock = new();
    private readonly ConcurrentDictionary<string, LovenseToy> discovered = new();
    private readonly ConcurrentDictionary<string, byte> connected = new();
    private readonly ConcurrentDictionary<string, TaskCompletionSource<bool>> connecting = new();
    private readonly ConcurrentDictionary<string, SemaphoreSlim> commandLocks = new();
    private readonly ConcurrentDictionary<string, TaskCompletionSource<bool>> pendingCommands = new();
    private TaskCompletionSource<int> bleStatus;
    private TaskCompletionSource<bool> scanStopped;
    private bool initialized;
    private bool disposed;

    // The SDK stores these function pointers beyond the registering call.
    private NotifyCallback notifyCallback;
    private CheckCallback checkCallback;
    private ToyCallback toyCallback;
    private ConnectCallback connectCallback;
    private BatteryCallback batteryCallback;

    public bool IsConnected(string id) => connected.ContainsKey(id);

    internal async Task<bool> CheckBluetooth(CancellationToken token)
    {
        lock (nativeLock)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            if (!initialized)
            {
                notifyCallback = OnNotify;
                checkCallback = result => Volatile.Read(ref bleStatus)?.TrySetResult(result);
                toyCallback = OnToy;
                connectCallback = OnConnected;
                batteryCallback = (id, battery) => logger.LogInformation("Lovense {Device} battery: {Battery}", ToyName(id), battery);
                Native._RegisterNotifyCallback(notifyCallback);
                Native._RegisterCheckBLECallback(checkCallback);
                Native._RegisterToyAddCallback(toyCallback);
                Native._RegisterConnectChangedCallback(connectCallback);
                Native._RegisterBatteryCallback(batteryCallback);
                initialized = true;
            }
            bleStatus = NewCompletion<int>();
            Native._CheckBLEStatus();
        }

        var result = await bleStatus.Task.WaitAsync(TimeSpan.FromSeconds(5), token);
        logger.LogInformation("Lovense native Bluetooth status: {Status}", result);
        return result == 0;
    }

    internal async Task<LovenseToy[]> Scan(TimeSpan duration, CancellationToken token)
    {
        // The SDK retains discovered toys across scans and may only report new toys.
        // Retain their identifiers so a known toy can be reconnected after a refresh.
        scanStopped = NewCompletion<bool>();
        lock (nativeLock)
            Native._StartBLEScan();
        try
        {
            await Task.Delay(duration, token);
        }
        finally
        {
            lock (nativeLock)
                Native._StopBLEScan();
            await scanStopped.Task.WaitAsync(TimeSpan.FromSeconds(5));
        }
        return discovered.Values.ToArray();
    }

    internal async Task<bool> Connect(LovenseToy toy, CancellationToken token)
    {
        if (IsConnected(toy.Id))
            return true;

        var completion = NewCompletion<bool>();
        connecting[toy.Id] = completion;
        try
        {
            lock (nativeLock)
                Native._ConnectToy(toy.Id);
            return await completion.Task.WaitAsync(TimeSpan.FromSeconds(12), token);
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            Disconnect(toy.Id);
            throw;
        }
        finally
        {
            connecting.TryRemove(toy.Id, out _);
        }
    }

    public async Task<bool> Send(string id, LovenseCommand command, int value, CancellationToken token = default)
    {
        var commandLock = commandLocks.GetOrAdd(id, _ => new SemaphoreSlim(1, 1));
        await commandLock.WaitAsync(token);
        var completion = NewCompletion<bool>();
        try
        {
            lock (nativeLock)
            {
                token.ThrowIfCancellationRequested();
                if (!IsConnected(id))
                    return false;
                pendingCommands[id] = completion;
                if (command == LovenseCommand.Position && value == 0)
                    Native._SendCommandToSolacePro(id, 0, 0, 100);
                else
                    Native._SendCommand(id, (int)command, value);
                logger.LogDebug("Lovense native command {Device}: {Command} = {Value}", ToyName(id), command, value);
            }

            // The DLL queues writes. Wait for its notification before dispatching another
            // command to the same toy, including when the gallery is replaced or stopped.
            try
            {
                return await completion.Task.WaitAsync(TimeSpan.FromSeconds(2));
            }
            catch (TimeoutException)
            {
                logger.LogWarning("Lovense SDK did not confirm {Command} for {Device} within two seconds", command, ToyName(id));
                return false;
            }
        }
        finally
        {
            pendingCommands.TryRemove(id, out _);
            commandLock.Release();
        }
    }

    internal void Disconnect(string id)
    {
        lock (nativeLock)
        {
            if (initialized)
                Native._DisConnectToy(id);
            connected.TryRemove(id, out _);
        }
    }

    internal void DisconnectAll()
    {
        foreach (var id in connected.Keys)
            Disconnect(id);
    }

    private void OnToy(string id, string name, string address, byte first, byte second)
    {
        if (string.IsNullOrWhiteSpace(id))
            return;
        var symbol = new string([(char)first, (char)second]).TrimEnd('\0', '0').ToLowerInvariant();
        var toy = new LovenseToy(id, name, symbol);
        if (discovered.TryAdd(id, toy))
            logger.LogInformation("Lovense discovered {Name} (model symbol {Symbol})", name, symbol);
    }

    private void OnConnected(string id, bool isConnected)
    {
        if (string.IsNullOrEmpty(id))
            return;
        if (isConnected)
            connected[id] = 0;
        else
        {
            connected.TryRemove(id, out _);
            if (pendingCommands.TryGetValue(id, out var commandCompletion))
                commandCompletion.TrySetResult(false);
        }

        if (connecting.TryGetValue(id, out var completion))
            completion.TrySetResult(isConnected);
        logger.LogInformation("Lovense native connection changed for {Device}: {Connected}", ToyName(id), isConnected);
    }

    private void OnNotify(int result, string id)
    {
        if (result == 1)
            Volatile.Read(ref scanStopped)?.TrySetResult(true);
        if (result == 8 && !string.IsNullOrEmpty(id) && connecting.TryGetValue(id, out var completion))
            completion.TrySetResult(false);
        if (result is 2 or 3 or 4 or 9 or 10 && !string.IsNullOrEmpty(id)
            && pendingCommands.TryGetValue(id, out var commandCompletion))
            commandCompletion.TrySetResult(result == 2);
        if (result == 9 && !string.IsNullOrEmpty(id))
            connected.TryRemove(id, out _);
        if (result == 10)
            connected.Clear();
        if (result is 3 or 4 or 6 or 8 or 9 or 10)
            logger.LogWarning("Lovense native notification {Result} ({Device})", (Notification)result, ToyName(id));
        else
            logger.LogDebug("Lovense native notification {Result} ({Device})", (Notification)result, ToyName(id));
    }

    private string ToyName(string id) => !string.IsNullOrEmpty(id) && discovered.TryGetValue(id, out var toy)
        ? toy.Name : "Bluetooth";

    private static TaskCompletionSource<T> NewCompletion<T>() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    public void Dispose()
    {
        lock (nativeLock)
        {
            if (disposed)
                return;
            disposed = true;
            if (initialized)
                Native._Quit();
            connected.Clear();
        }
    }

    private enum Notification
    {
        ScanStart, ScanStop, ExecuteSuccess, ExecuteFailed, AlreadyScanning,
        DisconnectSuccess, DisconnectError, ConnectionSuccess, ConnectionError,
        ToyNotConnected, BluetoothUnavailable
    }

    // The vendor's C# demo documents the full callback signatures, including discovery metadata.
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void NotifyCallback(int result, [MarshalAs(UnmanagedType.LPWStr)] string id);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void CheckCallback(int result);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void ToyCallback([MarshalAs(UnmanagedType.LPWStr)] string id,
        [MarshalAs(UnmanagedType.LPWStr)] string name, [MarshalAs(UnmanagedType.LPWStr)] string address,
        byte first, byte second);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void ConnectCallback([MarshalAs(UnmanagedType.LPWStr)] string id,
        [MarshalAs(UnmanagedType.I1)] bool connected);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void BatteryCallback([MarshalAs(UnmanagedType.LPWStr)] string id,
        [MarshalAs(UnmanagedType.LPWStr)] string battery);

    private static class Native
    {
        private const string Library = "LovenseBLE_Lib.dll";
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _RegisterNotifyCallback(NotifyCallback callback);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _RegisterCheckBLECallback(CheckCallback callback);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _RegisterToyAddCallback(ToyCallback callback);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _RegisterConnectChangedCallback(ConnectCallback callback);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _RegisterBatteryCallback(BatteryCallback callback);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _CheckBLEStatus();
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _StartBLEScan();
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _StopBLEScan();
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode, ExactSpelling = true)] internal static extern void _ConnectToy(string id);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode, ExactSpelling = true)] internal static extern void _DisConnectToy(string id);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode, ExactSpelling = true)] internal static extern void _SendCommand(string id, int command, int value);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode, ExactSpelling = true)] internal static extern void _SendCommandToSolacePro(string id, int speed, int low, int high);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void _Quit();
    }
}
