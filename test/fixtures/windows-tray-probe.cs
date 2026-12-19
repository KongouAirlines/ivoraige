using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

// Development-only observer and resident driver for the Windows tray.
public static class WindowsTrayProbe {
    const int DeadlineMs = 10000;
    const uint CreateSuspended = 0x4;
    const uint CreateNoWindow = 0x08000000;
    const uint ExtendedStartupInfoPresent = 0x00080000;
    const uint StartfUseStdHandles = 0x100;
    const uint StartfUseShowWindow = 0x1;
    const uint KillOnJobClose = 0x2000;
    const int BasicAccounting = 1;
    const int ExtendedLimits = 9;
    const uint WaitTimeout = 258;
    const uint CloseMessage = 0x10;
    static readonly IntPtr HandleList = new IntPtr(0x00020002);
    delegate bool WindowCallback(IntPtr window, IntPtr parameter);

    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes {
        public int Size;
        public IntPtr Descriptor;
        public int Inherit;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags;
        public ushort ShowWindow, ReservedBytes;
        public IntPtr ReservedPointer, StdInput, StdOutput, StdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfoEx {
        public StartupInfo Info;
        public IntPtr Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JobAccounting {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JobBasicLimits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits {
        public JobBasicLimits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessMemory {
        public uint Size, PageFaults;
        public UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool, PeakNonPagedPool, NonPagedPool;
        public UIntPtr PagefileUsage, PeakPagefileUsage, PrivateUsage;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeFileHandle CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits data, int bytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, out JobAccounting data, int bytes, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, out JobLimits data, int bytes, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CreatePipe(out SafeFileHandle reader, out SafeFileHandle writer, ref SecurityAttributes attributes, uint bytes);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, ref SecurityAttributes attributes,
        uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute,
        IntPtr value, IntPtr bytes, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes,
        bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeFileHandle process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(SafeFileHandle thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(SafeFileHandle handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(SafeFileHandle process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessHandleCount(SafeFileHandle process, out uint count);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool K32GetProcessMemoryInfo(SafeFileHandle process, ref ProcessMemory memory, uint bytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(SafeFileHandle process, uint code);
    [DllImport("user32.dll")]
    static extern bool EnumThreadWindows(uint thread, WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int GetClassNameW(IntPtr window, StringBuilder name, int limit);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern bool PostMessageW(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);

    static int Size<T>() { return Marshal.SizeOf(typeof(T)); }

    static void Check(bool success, string operation) {
        if (!success) {
            var error = new Win32Exception(Marshal.GetLastWin32Error());
            throw new IOException(operation + " failed (Win32 " + error.NativeErrorCode + "): " + error.Message, error);
        }
    }

    static string AbsolutePath(string value) {
        string root = Path.GetPathRoot(value);
        if (root == null || root.Length < 3 || value.IndexOf('"') >= 0)
            throw new ArgumentException("Expected an absolute path");
        return Path.GetFullPath(value);
    }

    static string QuotePath(string path) {
        return "\"" + path + new string('\\', path.Length - path.TrimEnd('\\').Length) + "\"";
    }

    static ProcessInfo StartSuspended(string executable, string arguments, SafeFileHandle writer, SafeFileHandle nul) {
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        Check(size != IntPtr.Zero, "Size process attribute list");
        IntPtr list = Marshal.AllocHGlobal(size);
        IntPtr handles = IntPtr.Zero;
        bool initialized = false;
        try {
            Check(InitializeProcThreadAttributeList(list, 1, 0, ref size), "Initialize process attribute list");
            initialized = true;
            int bytes = (writer == null ? 1 : 2) * IntPtr.Size;
            handles = Marshal.AllocHGlobal(bytes);
            Marshal.WriteIntPtr(handles, nul.DangerousGetHandle());
            if (writer != null) Marshal.WriteIntPtr(handles, IntPtr.Size, writer.DangerousGetHandle());
            Check(UpdateProcThreadAttribute(list, 0, HandleList, handles, new IntPtr(bytes),
                IntPtr.Zero, IntPtr.Zero), "Restrict inherited process handles");
            var startup = new StartupInfoEx {
                Info = new StartupInfo {
                    Size = Size<StartupInfoEx>(), Flags = StartfUseStdHandles | StartfUseShowWindow,
                    StdOutput = (writer ?? nul).DangerousGetHandle(),
                    StdInput = nul.DangerousGetHandle(), StdError = nul.DangerousGetHandle()
                },
                Attributes = list
            };
            var command = new StringBuilder(QuotePath(executable) + " " + arguments);
            ProcessInfo info;
            Check(CreateProcessW(executable, command, IntPtr.Zero, IntPtr.Zero, true,
                CreateSuspended | CreateNoWindow | ExtendedStartupInfoPresent, IntPtr.Zero, null, ref startup, out info),
                "Start tray suspended");
            return info;
        } finally {
            if (initialized) DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(handles);
            Marshal.FreeHGlobal(list);
        }
    }

    static SafeFileHandle CreateTrayJob() {
        var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        try {
            Check(!job.IsInvalid, "Create tray job");
            var limits = new JobLimits { Basic = new JobBasicLimits { Flags = KillOnJobClose } };
            Check(SetInformationJobObject(job, ExtendedLimits, ref limits, Size<JobLimits>()), "Configure tray job");
            return job;
        } catch {
            job.Dispose();
            throw;
        }
    }

    static void AssignToJob(SafeFileHandle job, SafeFileHandle process) {
        if (AssignProcessToJobObject(job, process)) return;
        int error = Marshal.GetLastWin32Error();
        TerminateProcess(process, 1);
        throw new IOException("Cannot assign suspended tray to the observer job (Win32 " + error + ")");
    }

    static JobAccounting CompletedAccounting(SafeFileHandle job) {
        // Called after the owned process handle signalled and the measurement
        // stopped. CI observed ActiveProcesses == 1 at this point. Give the job
        // a bounded interval to retire that single process. Never discount an
        // extra process, even if it has already exited.
        var clock = Stopwatch.StartNew();
        for (;;) {
            JobAccounting accounting;
            Check(QueryInformationJobObject(job, BasicAccounting, out accounting, Size<JobAccounting>(), IntPtr.Zero),
                "Query tray job process count");
            if (accounting.TotalProcesses != 1 || accounting.ActiveProcesses != 1 ||
                clock.ElapsedMilliseconds >= 1000) return accounting;
            Thread.Sleep(5);
        }
    }

    static ulong PeakCommit(SafeFileHandle job) {
        JobLimits limits;
        Check(QueryInformationJobObject(job, ExtendedLimits, out limits, Size<JobLimits>(), IntPtr.Zero),
            "Query tray job peak process memory");
        // Peak private memory commit of any process associated with this job, in bytes.
        ulong peak = limits.PeakProcessMemoryUsed.ToUInt64();
        if (peak == 0) throw new IOException("Tray job peak process commit is unavailable");
        return peak;
    }

    static string ReadStatus(SafeFileHandle reader) {
        // The child has exited and was the only process that inherited the writer.
        using (var stream = new FileStream(reader, FileAccess.Read)) {
            var bytes = new byte[4096];
            int length = 0;
            while (length < bytes.Length) {
                int count = stream.Read(bytes, length, bytes.Length - length);
                if (count == 0) break;
                length += count;
            }
            if (length == bytes.Length || length == 0 || bytes[length - 1] != '\n')
                throw new IOException("Tray status is missing, oversized, or unterminated");
            if (--length > 0 && bytes[length - 1] == '\r') length--;
            if (length == 0) throw new IOException("Tray status is empty");
            for (int i = 0; i < length; i++) {
                if (bytes[i] < 0x20 || bytes[i] > 0x7e) throw new IOException("Expected one printable ASCII status line");
            }
            return Encoding.ASCII.GetString(bytes, 0, length);
        }
    }

    static string Observe(string executable, string directory) {
        using (var job = CreateTrayJob()) {
            var security = new SecurityAttributes { Size = Size<SecurityAttributes>(), Inherit = 1 };
            SafeFileHandle reader, writer;
            Check(CreatePipe(out reader, out writer, ref security, 4096), "Create tray output pipe");
            using (reader)
            using (writer)
            using (var nul = CreateFileW("NUL", 0xc0000000, 3, ref security, 3, 0, IntPtr.Zero)) {
                Check(!nul.IsInvalid, "Open null standard input and error");
                var clock = Stopwatch.StartNew();
                var info = StartSuspended(executable, "--probe-status " + QuotePath(directory), writer, nul);
                using (var process = new SafeFileHandle(info.Process, true))
                using (var thread = new SafeFileHandle(info.Thread, true)) {
                    AssignToJob(job, process);
                    writer.Dispose();
                    if (ResumeThread(thread) != 1) throw new IOException("Cannot resume suspended tray exactly once");
                    long remaining = DeadlineMs - clock.ElapsedMilliseconds;
                    uint waited = remaining > 0 ? WaitForSingleObject(process, (uint)remaining) : WaitTimeout;
                    clock.Stop();
                    if (waited == WaitTimeout || clock.ElapsedMilliseconds >= DeadlineMs)
                        throw new TimeoutException("Tray status exceeded 10 seconds");
                    Check(waited == 0, "Wait for tray status");
                    uint exit;
                    Check(GetExitCodeProcess(process, out exit), "Read tray exit code");
                    if (exit != 0) throw new IOException("Tray status returned exit code " + exit);
                }
                // Compare the cumulative count so a child that already exited still fails the check.
                var accounting = CompletedAccounting(job);
                if (accounting.TotalProcesses != 1 || accounting.ActiveProcesses != 0)
                    throw new IOException("Expected one completed process in the tray job. Observed " + accounting.TotalProcesses
                        + " total and " + accounting.ActiveProcesses + " active");
                ulong peakPrivateBytes = PeakCommit(job);
                string output = ReadStatus(reader).Replace("\\", "\\\\").Replace("\"", "\\\"");
                return String.Format(CultureInfo.InvariantCulture,
                    "{{\"output\":\"{0}\",\"processes\":{1},\"peakPrivateBytes\":{2},\"elapsedMs\":{3:0.###}}}",
                    output, accounting.TotalProcesses, peakPrivateBytes, clock.Elapsed.TotalMilliseconds);
            }
        }
    }

    static bool IsTrayWindow(IntPtr window, ProcessInfo info) {
        uint pid;
        if (GetWindowThreadProcessId(window, out pid) != info.ThreadId || pid != info.ProcessId) return false;
        var name = new StringBuilder(64);
        return GetClassNameW(window, name, name.Capacity) != 0 && name.ToString() == "ivoraige.Tray";
    }

    static IntPtr FindTrayWindow(ProcessInfo info) {
        IntPtr found = IntPtr.Zero;
        EnumThreadWindows(info.ThreadId, (window, parameter) => {
            if (!IsTrayWindow(window, info)) return true;
            found = window;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    static void WaitForTrayWindow(ProcessInfo info, SafeFileHandle process) {
        var deadline = Stopwatch.StartNew();
        while (deadline.ElapsedMilliseconds < DeadlineMs) {
            uint status = WaitForSingleObject(process, 20);
            if (status == 0) throw new IOException("Tray exited before its notification window appeared");
            Check(status == WaitTimeout, "Wait for tray notification window");
            if (FindTrayWindow(info) != IntPtr.Zero) return;
        }
        throw new TimeoutException("Tray notification window did not appear within 10 seconds");
    }

    static string ReadResidentCommand(bool sampling) {
        using (var stdin = Console.OpenStandardInput()) {
            int first = stdin.ReadByte();
            string command = first == 'c' ? "close" : sampling && first == 's' ? "sample" : null;
            if (command == null) return null;
            for (int i = 1; i < command.Length; i++) if (stdin.ReadByte() != command[i]) return null;
            int ending = stdin.ReadByte();
            return ending == '\n' || ending == '\r' && stdin.ReadByte() == '\n' ? command : null;
        }
    }

    static IOException EarlyTrayExit(SafeFileHandle process, string message) {
        uint exit;
        Check(GetExitCodeProcess(process, out exit), "Read early tray exit code");
        return new IOException(String.Format(CultureInfo.InvariantCulture, "{0} (exit code 0x{1:X8})", message, exit));
    }

    static string WaitForResidentCommand(SafeFileHandle process, bool sampling, out bool sample) {
        // The long-running reader is a background thread. Closing the job and
        // exiting the driver also works when this reader has no input or EOF.
        sample = false;
        var command = Task.Factory.StartNew(() => ReadResidentCommand(sampling), CancellationToken.None,
            TaskCreationOptions.LongRunning, TaskScheduler.Default);
        var finished = ((IAsyncResult)command).AsyncWaitHandle;
        uint status = WaitForMultipleObjects(2,
            new[] { process.DangerousGetHandle(), finished.SafeWaitHandle.DangerousGetHandle() }, false, 60000);
        GC.KeepAlive(finished);
        if (status == 0) throw EarlyTrayExit(process, "Tray exited before the close command");
        if (status == WaitTimeout) return "Tray driver stdin exceeded 60 seconds";
        Check(status == 1, "Wait for tray driver stdin");
        using (command) {
            try {
                string line = command.GetAwaiter().GetResult();
                sample = line == "sample";
                return line != null ? null : sampling ? "Expected sample or close on tray driver stdin" :
                    "Expected a close line on tray driver stdin";
            }
            catch (IOException) { return "Could not read the close command on tray driver stdin"; }
        }
    }

    static void WriteResidentSample(SafeFileHandle job, SafeFileHandle process, Stopwatch clock) {
        JobAccounting accounting;
        Check(QueryInformationJobObject(job, BasicAccounting, out accounting, Size<JobAccounting>(), IntPtr.Zero),
            "Query live tray job process count");
        uint handles;
        Check(GetProcessHandleCount(process, out handles), "Query owned tray handle count");
        var memory = new ProcessMemory { Size = (uint)Size<ProcessMemory>() };
        Check(K32GetProcessMemoryInfo(process, ref memory, memory.Size), "Query owned tray private commit");
        Console.WriteLine(String.Format(CultureInfo.InvariantCulture,
            "{{\"handles\":{0},\"privateBytes\":{1},\"peakPrivateBytes\":{2},\"processes\":{3},\"activeProcesses\":{4},\"elapsedMs\":{5:0.###}," +
            "\"workingSetBytes\":{6},\"cpuMs\":{7:0.###}}}",
            handles, memory.PrivateUsage.ToUInt64(), PeakCommit(job), accounting.TotalProcesses,
            accounting.ActiveProcesses, clock.Elapsed.TotalMilliseconds, memory.WorkingSet.ToUInt64(),
            TimeSpan.FromTicks(accounting.UserTime + accounting.KernelTime).TotalMilliseconds));
        Console.Out.Flush();
    }

    static int DriveResident(string[] args, bool sampling) {
        string executable = AbsolutePath(args[1]);
        string node = AbsolutePath(args[2]);
        string bridge = AbsolutePath(args[3]);
        string directory = AbsolutePath(args[4]);
        string key = args[5];
        if (!System.Text.RegularExpressions.Regex.IsMatch(key, @"\A[a-f0-9]{64}\z"))
            throw new ArgumentException("Expected a lowercase 64-hex tray shell key");
        if (!File.Exists(node) || !File.Exists(bridge) || !Directory.Exists(directory))
            throw new ArgumentException("The Node executable, bridge script and data directory must exist");
        string arguments = String.Join(" ", QuotePath(node), QuotePath(bridge), QuotePath(directory), "\"\"", key, "run");
        var security = new SecurityAttributes { Size = Size<SecurityAttributes>(), Inherit = 1 };
        using (var job = CreateTrayJob())
        using (var nul = CreateFileW("NUL", 0xc0000000, 3, ref security, 3, 0, IntPtr.Zero)) {
            Check(!nul.IsInvalid, "Open null tray standard handles");
            double closeMs;
            uint exit;
            string failure;
            var clock = Stopwatch.StartNew();
            var info = StartSuspended(executable, arguments, null, nul);
            using (var process = new SafeFileHandle(info.Process, true))
            using (var thread = new SafeFileHandle(info.Thread, true)) {
                AssignToJob(job, process);
                if (ResumeThread(thread) != 1) throw new IOException("Cannot resume suspended tray exactly once");
                WaitForTrayWindow(info, process);
                Console.WriteLine("{{\"ready\":true,\"pid\":{0}}}", info.ProcessId);
                Console.Out.Flush();
                bool sample;
                do {
                    failure = WaitForResidentCommand(process, sampling, out sample);
                    if (sample) WriteResidentSample(job, process, clock);
                } while (sample);
                var window = FindTrayWindow(info);
                if (window == IntPtr.Zero || WaitForSingleObject(process, 0) != WaitTimeout || !IsTrayWindow(window, info))
                    throw new IOException("The owned tray notification window disappeared before close");
                var close = Stopwatch.StartNew();
                Check(PostMessageW(window, CloseMessage, IntPtr.Zero, IntPtr.Zero), "Post WM_CLOSE to the owned tray window");
                uint waited = WaitForSingleObject(process, DeadlineMs);
                if (waited == WaitTimeout) throw new TimeoutException("Tray did not exit within 10 seconds of WM_CLOSE");
                Check(waited == 0, "Wait for owned tray to exit");
                closeMs = close.Elapsed.TotalMilliseconds;
                Check(GetExitCodeProcess(process, out exit), "Read tray exit code");
            }
            var accounting = CompletedAccounting(job);
            if (accounting.TotalProcesses == 0 || accounting.ActiveProcesses != 0)
                throw new IOException("Tray job still has unconfirmed process cleanup");
            if (failure != null) throw new IOException(failure);
            if (sampling) {
                Console.WriteLine(String.Format(CultureInfo.InvariantCulture,
                    "{{\"processes\":{0},\"activeProcesses\":{1},\"exitCode\":{2},\"closeMs\":{3:0.###},\"peakPrivateBytes\":{4},\"elapsedMs\":{5:0.###}}}",
                    accounting.TotalProcesses, accounting.ActiveProcesses, exit, closeMs, PeakCommit(job),
                    clock.Elapsed.TotalMilliseconds));
                Console.Out.Flush();
                return exit == 0 ? 0 : 1;
            }
            Console.WriteLine(String.Format(CultureInfo.InvariantCulture,
                "{{\"processes\":{0},\"exitCode\":{1},\"closeMs\":{2:0.###},\"peakPrivateBytes\":{3}}}",
                accounting.TotalProcesses, exit, closeMs, PeakCommit(job)));
            Console.Out.Flush();
            return exit == 0 ? 0 : 1;
        }
    }

    static int Main(string[] args) {
        try {
            if (args.Length > 0 && args[0] == "--resident") {
                bool sampling = args.Length == 7 && args[6] == "--sample";
                if (args.Length != 6 && !sampling) throw new ArgumentException(
                    "Usage: windows-tray-probe --resident <tray.exe> <node.exe> <bridge.mjs> <data directory> <shellKey> [--sample]");
                return DriveResident(args, sampling);
            }
            if (args.Length != 2) throw new ArgumentException("Usage: windows-tray-probe <absolute tray exe> <absolute data directory>");
            if (args[0] == "--wait-hint") {
                if (!System.Text.RegularExpressions.Regex.IsMatch(args[1], @"\A[a-f0-9]{64}\z")) return 2;
                bool created;
                using (var hint = new System.Threading.EventWaitHandle(false,
                       System.Threading.EventResetMode.AutoReset, "Local\\ivoraige-tray-changed-" + args[1], out created)) {
                    if (!created) return 3;
                    Console.WriteLine("ready");
                    return hint.WaitOne(10000) ? 0 : 4;
                }
            }
            Console.WriteLine(Observe(AbsolutePath(args[0]), AbsolutePath(args[1])));
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
