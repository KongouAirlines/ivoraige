using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Development-only observer for the tray's --probe-status entry point.
public static class WindowsTrayProbe {
    const int DeadlineMs = 10000;
    const uint CreateSuspended = 0x4;
    const uint CreateNoWindow = 0x08000000;
    const uint ExtendedStartupInfoPresent = 0x00080000;
    const uint StartfUseStdHandles = 0x100;
    const uint KillOnJobClose = 0x2000;
    const int BasicAccounting = 1;
    const int ExtendedLimits = 9;
    const uint WaitTimeout = 258;
    static readonly IntPtr HandleList = new IntPtr(0x00020002);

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
    static extern bool GetExitCodeProcess(SafeFileHandle process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(SafeFileHandle process, uint code);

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

    static ProcessInfo StartSuspended(string executable, string directory, SafeFileHandle writer, SafeFileHandle nul) {
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        Check(size != IntPtr.Zero, "Size process attribute list");
        IntPtr list = Marshal.AllocHGlobal(size);
        IntPtr handles = IntPtr.Zero;
        bool initialized = false;
        try {
            Check(InitializeProcThreadAttributeList(list, 1, 0, ref size), "Initialize process attribute list");
            initialized = true;
            handles = Marshal.AllocHGlobal(2 * IntPtr.Size);
            Marshal.WriteIntPtr(handles, writer.DangerousGetHandle());
            Marshal.WriteIntPtr(handles, IntPtr.Size, nul.DangerousGetHandle());
            Check(UpdateProcThreadAttribute(list, 0, HandleList, handles, new IntPtr(2 * IntPtr.Size),
                IntPtr.Zero, IntPtr.Zero), "Restrict inherited process handles");
            var startup = new StartupInfoEx {
                Info = new StartupInfo {
                    Size = Size<StartupInfoEx>(), Flags = StartfUseStdHandles, StdOutput = writer.DangerousGetHandle(),
                    StdInput = nul.DangerousGetHandle(), StdError = nul.DangerousGetHandle()
                },
                Attributes = list
            };
            var command = new StringBuilder(QuotePath(executable) + " --probe-status " + QuotePath(directory));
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
        using (var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero)) {
            Check(!job.IsInvalid, "Create tray job");
            var limits = new JobLimits { Basic = new JobBasicLimits { Flags = KillOnJobClose } };
            Check(SetInformationJobObject(job, ExtendedLimits, ref limits, Size<JobLimits>()), "Configure tray job");
            var security = new SecurityAttributes { Size = Size<SecurityAttributes>(), Inherit = 1 };
            SafeFileHandle reader, writer;
            Check(CreatePipe(out reader, out writer, ref security, 4096), "Create tray output pipe");
            using (reader)
            using (writer)
            using (var nul = CreateFileW("NUL", 0xc0000000, 3, ref security, 3, 0, IntPtr.Zero)) {
                Check(!nul.IsInvalid, "Open null standard input and error");
                var clock = Stopwatch.StartNew();
                var info = StartSuspended(executable, directory, writer, nul);
                using (var process = new SafeFileHandle(info.Process, true))
                using (var thread = new SafeFileHandle(info.Thread, true)) {
                    if (!AssignProcessToJobObject(job, process)) {
                        int error = Marshal.GetLastWin32Error();
                        TerminateProcess(process, 1);
                        throw new IOException("Cannot assign suspended tray to the observer job (Win32 " + error + ")");
                    }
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
                JobAccounting accounting;
                // Compare the cumulative count so a child that already exited still fails the check.
                Check(QueryInformationJobObject(job, BasicAccounting, out accounting, Size<JobAccounting>(), IntPtr.Zero),
                    "Query tray job process count");
                if (accounting.TotalProcesses != 1 || accounting.ActiveProcesses != 0)
                    throw new IOException("Expected one completed process in the tray job. Observed " + accounting.TotalProcesses
                        + " total and " + accounting.ActiveProcesses + " active");
                Check(QueryInformationJobObject(job, ExtendedLimits, out limits, Size<JobLimits>(), IntPtr.Zero),
                    "Query tray job peak process memory");
                // Peak private memory commit of any process associated with this job, in bytes.
                ulong peakPrivateBytes = limits.PeakProcessMemoryUsed.ToUInt64();
                if (peakPrivateBytes == 0) throw new IOException("Tray job peak process commit is unavailable");
                string output = ReadStatus(reader).Replace("\\", "\\\\").Replace("\"", "\\\"");
                return String.Format(CultureInfo.InvariantCulture,
                    "{{\"output\":\"{0}\",\"processes\":{1},\"peakPrivateBytes\":{2},\"elapsedMs\":{3:0.###}}}",
                    output, accounting.TotalProcesses, peakPrivateBytes, clock.Elapsed.TotalMilliseconds);
            }
        }
    }

    static int Main(string[] args) {
        try {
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
