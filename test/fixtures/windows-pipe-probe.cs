using System;
using System.IO;
using System.IO.Pipes;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class WindowsPipeProbe {
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool ImpersonateAnonymousToken(IntPtr thread);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool RevertToSelf();
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool LookupPrivilegeValue(string system, string name, out long luid);
    [StructLayout(LayoutKind.Sequential, Pack = 4)] struct Privilege { public uint Count; public long Luid; public uint Attributes; }
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr token, bool all, ref Privilege privileges, uint length, IntPtr previous, IntPtr result);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int type, IntPtr data, int size, out int needed);
    static void AssertPrivilegeRemoved(IntPtr token, long luid) {
        int size;
        GetTokenInformation(token, 3, IntPtr.Zero, 0, out size);
        var data = Marshal.AllocHGlobal(size);
        try {
            if (!GetTokenInformation(token, 3, data, size, out size)) throw new Exception("Cannot verify reduced token");
            int count = Marshal.ReadInt32(data);
            for (int i = 0; i < count; i++) {
                if (Marshal.ReadInt64(data, 4 + i * 12) == luid) throw new Exception("Test privilege was not removed");
            }
        } finally { Marshal.FreeHGlobal(data); }
    }
    static string Name(string address) { return address.Substring(@"\\.\pipe\".Length); }

    static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            string result;
            switch (args[0]) {
                case "inspect-pipe": result = Inspect(args[1]); break;
                case "anonymous-denied": result = AnonymousDenied(args[1]); break;
                case "reject-server": result = RejectInsecureServer(args[1], args[2]); break;
                case "without-impersonation-privilege": return WithoutImpersonationPrivilege(args[1], args[2]);
                case "sid":
                    using (var identity = WindowsIdentity.GetCurrent()) result = identity.User.Value;
                    break;
                case "assert-private-path": result = AssertPrivatePath(args[1]); break;
                case "path-sddl": result = GetPathAcl(args[1]).GetSecurityDescriptorSddlForm(AccessControlSections.Owner | AccessControlSections.Access); break;
                case "allow-path-rule": ChangePathRule(args[1], args[2], args[3], true); return 0;
                case "remove-path-rule": ChangePathRule(args[1], args[2], args[3], false); return 0;
                case "set-administrator-owner": result = SetAdministratorOwner(args[1]); break;
                case "path-owner": result = GetPathAcl(args[1]).GetOwner(typeof(SecurityIdentifier)).Value; break;
                default: throw new ArgumentException("Unknown probe operation");
            }
            Console.WriteLine(result);
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error);
            return 1;
        }
    }

    static FileSystemSecurity GetPathAcl(string path) {
        if (Directory.Exists(path)) return Directory.GetAccessControl(path);
        return File.GetAccessControl(path);
    }

    static void SetPathAcl(string path, FileSystemSecurity acl) {
        var directoryAcl = acl as DirectorySecurity;
        if (directoryAcl != null) Directory.SetAccessControl(path, directoryAcl);
        else File.SetAccessControl(path, (FileSecurity)acl);
    }

    static string AssertPrivatePath(string path) {
        var acl = GetPathAcl(path);
        var owner = acl.GetOwner(typeof(SecurityIdentifier)).Value;
        using (var identity = WindowsIdentity.GetCurrent()) {
            if (!acl.AreAccessRulesProtected || owner != identity.User.Value) throw new Exception("Bad private path owner or inheritance");
        }
        var rules = acl.GetAccessRules(true, true, typeof(SecurityIdentifier));
        if (rules.Count != 1) throw new Exception("Expected one private path ACE");
        var rule = (FileSystemAccessRule)rules[0];
        if (rule.IdentityReference.Value != owner || rule.AccessControlType != AccessControlType.Allow ||
            rule.IsInherited || rule.FileSystemRights != FileSystemRights.FullControl) throw new Exception("Bad private path ACE");
        return owner;
    }

    static void ChangePathRule(string path, string sid, string rights, bool add) {
        var acl = GetPathAcl(path);
        var rule = new FileSystemAccessRule(new SecurityIdentifier(sid),
            (FileSystemRights)Enum.Parse(typeof(FileSystemRights), rights), AccessControlType.Allow);
        if (add) acl.AddAccessRule(rule);
        else acl.RemoveAccessRuleSpecific(rule);
        SetPathAcl(path, acl);
        bool installed = false;
        foreach (FileSystemAccessRule applied in GetPathAcl(path).GetAccessRules(true, false, typeof(SecurityIdentifier))) {
            if (applied.IdentityReference.Equals(rule.IdentityReference) && applied.AccessControlType == rule.AccessControlType &&
                (applied.FileSystemRights & rule.FileSystemRights) == rule.FileSystemRights) installed = true;
        }
        if (installed != add) throw new Exception("Path ACL change was not applied");
    }

    static string SetAdministratorOwner(string path) {
        using (var identity = WindowsIdentity.GetCurrent()) {
            if (!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator)) return "not-elevated";
        }
        var acl = GetPathAcl(path);
        acl.SetOwner(new SecurityIdentifier("S-1-5-32-544"));
        SetPathAcl(path, acl);
        return "elevated";
    }

    public static string Inspect(string address) {
        using (var pipe = new NamedPipeClientStream(".", Name(address), PipeDirection.InOut, PipeOptions.None, TokenImpersonationLevel.Identification)) {
            pipe.Connect(5000);
            var descriptor = new RawSecurityDescriptor(pipe.GetAccessControl().GetSecurityDescriptorBinaryForm(), 0);
            var owner = descriptor.Owner.Value;
            var dacl = descriptor.DiscretionaryAcl;
            using (var identity = WindowsIdentity.GetCurrent()) {
                if ((descriptor.ControlFlags & ControlFlags.DiscretionaryAclProtected) == 0 ||
                    dacl == null || dacl.Count != 1 || owner != identity.User.Value) throw new Exception("Bad native pipe ACL");
            }
            var rule = dacl[0] as CommonAce;
            // Named pipes use a file security descriptor. The .NET pipe rights enum omits FILE_DELETE_CHILD.
            if (rule == null || rule.AceType != AceType.AccessAllowed || rule.AceFlags != AceFlags.None ||
                rule.SecurityIdentifier.Value != owner || rule.AccessMask != 0x1f01ff) throw new Exception("Bad native pipe ACE");
            var bytes = Encoding.UTF8.GetBytes("probe\n");
            pipe.Write(bytes, 0, bytes.Length);
            using (var reader = new StreamReader(pipe)) {
                if (reader.ReadLine() != "accepted") throw new Exception("Owner exchange failed");
            }
            return owner + ":" + Process.GetCurrentProcess().Id;
        }
    }
    public static string AnonymousDenied(string address) {
        if (!ImpersonateAnonymousToken(GetCurrentThread())) throw new Exception("Anonymous impersonation unavailable");
        string sid;
        int error;
        try {
            using (var identity = WindowsIdentity.GetCurrent(true)) sid = identity.User.Value;
            using (var handle = CreateFile(address, 0xc0000000, 0, IntPtr.Zero, 3, 0x00110000, IntPtr.Zero)) {
                error = Marshal.GetLastWin32Error();
                if (!handle.IsInvalid) throw new Exception("Foreign TokenUser connected");
            }
        } finally { if (!RevertToSelf()) Environment.FailFast("Probe identity reset failed"); }
        if (sid != "S-1-5-7" || error != 5) throw new Exception("Expected anonymous TokenUser and ERROR_ACCESS_DENIED");
        return sid + ":ERROR_ACCESS_DENIED";
    }
    public static string RejectInsecureServer(string address, string descriptor) {
        var acl = new PipeSecurity();
        using (var identity = WindowsIdentity.GetCurrent()) {
            acl.SetOwner(identity.User);
            acl.AddAccessRule(new PipeAccessRule(identity.User, PipeAccessRights.FullControl, AccessControlType.Allow));
        }
        switch (descriptor) {
            case "foreign-ace":
                acl.SetAccessRuleProtection(true, false);
                acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier("S-1-1-0"), PipeAccessRights.ReadWrite, AccessControlType.Allow));
                break;
            case "unprotected":
                acl.SetAccessRuleProtection(false, false);
                break;
            default: throw new ArgumentException("Unknown pipe descriptor");
        }
        using (var pipe = new NamedPipeServerStream(Name(address), PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, acl)) {
            var connected = pipe.WaitForConnectionAsync();
            Console.WriteLine("ready"); Console.Out.Flush();
            if (!connected.Wait(10000)) throw new Exception("No client connected");
            var bytes = new byte[1024];
            var read = pipe.ReadAsync(bytes, 0, bytes.Length);
            try {
                if (!read.Wait(5000) || read.Result != 0) throw new Exception("Client transmitted to insecure server");
            } catch (AggregateException error) {
                if (!(error.InnerException is IOException)) throw;
            }
        }
        return "no-data";
    }
    public static int WithoutImpersonationPrivilege(string node, string script) {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), 0x28, out token)) throw new Exception("Cannot inspect test token");
        try {
            long luid;
            if (!LookupPrivilegeValue(null, "SeImpersonatePrivilege", out luid)) throw new Exception("Cannot locate test privilege");
            // Remove only from this disposable probe process and its children.
            // No account, policy, group, ACL or persistent OS setting changes.
            var privilege = new Privilege { Count = 1, Luid = luid, Attributes = 4 };
            if (!AdjustTokenPrivileges(token, false, ref privilege, 0, IntPtr.Zero, IntPtr.Zero)) throw new Exception("Cannot reduce test token");
            int error = Marshal.GetLastWin32Error();
            if (error != 0 && error != 1300) throw new Exception("Cannot reduce test token");
            AssertPrivilegeRemoved(token, luid);
        } finally { CloseHandle(token); }
        var start = new ProcessStartInfo(node, "\"" + script + "\"") { UseShellExecute = false };
        using (var child = Process.Start(start)) {
            if (!child.WaitForExit(30000)) { child.Kill(); throw new Exception("Reduced-token transport timeout"); }
            return child.ExitCode;
        }
    }
}
