// The "VATSIM Remote.exe" people double-click. It keeps the companion service running out of
// sight and puts an icon near the clock. Built with the C# compiler that comes with Windows.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("VATSIM Remote")]
[assembly: AssemblyProduct("VATSIM Remote")]

static class Program
{
    const string Page = "http://127.0.0.1:48801/";
    const string Id = "Local\\VATSIM-Remote-";
    static NotifyIcon icon;
    static Process service;
    static IntPtr job;
    static volatile bool quitting;
    static string offered = "";

    [STAThread]
    static int Main(string[] args)
    {
        bool quit = Array.IndexOf(args, "--quit") >= 0;
        bool quiet = Array.IndexOf(args, "--background") >= 0;
        bool first;
        using (var only = new Mutex(true, Id + "running", out first))
        using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset, Id + "stop"))
        {
            if (!first)
            {
                if (quit) stop.Set(); else if (!quiet) Open();
                return 0;
            }
            if (quit) return 0;
            Application.EnableVisualStyles();
            job = MakeJob();
            var menu = new ContextMenuStrip();
            menu.Items.Add("Open VATSIM Remote", null, delegate { Open(); });
            menu.Items.Add("Quit", null, delegate { Application.Exit(); });
            icon = new NotifyIcon { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Text = "VATSIM Remote", ContextMenuStrip = menu, Visible = true };
            icon.DoubleClick += delegate { Open(); };
            icon.BalloonTipClicked += delegate { Open(); };
            new Thread(Keep) { IsBackground = true }.Start();
            var timer = new System.Windows.Forms.Timer { Interval = 1000 };
            int ticks = 0;
            timer.Tick += delegate
            {
                if (stop.WaitOne(0)) { Application.Exit(); return; }
                if (++ticks % 60 == 30) ThreadPool.QueueUserWorkItem(delegate { LookForUpdate(); });
            };
            timer.Start();
            if (!quiet) ThreadPool.QueueUserWorkItem(delegate { WaitThenOpen(); });
            Application.Run();
            quitting = true;
            icon.Visible = false;
            try { if (service != null && !service.HasExited) service.Kill(); } catch { }
            return 0;
        }
    }

    // Starts the service, and starts it again if it ever stops by itself.
    static void Keep()
    {
        string root = Path.GetDirectoryName(Application.ExecutablePath);
        while (!quitting)
        {
            var started = DateTime.UtcNow;
            try
            {
                service = Process.Start(new ProcessStartInfo(Path.Combine(root, "runtime\\node.exe"), "\"" + Path.Combine(root, "app\\server.mjs") + "\"")
                { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = root });
                AssignProcessToJobObject(job, service.Handle);
                service.WaitForExit();
            }
            catch { }
            if (!quitting) Thread.Sleep((DateTime.UtcNow - started).TotalSeconds < 10 ? 10000 : 1000);
        }
    }

    static void Open() { try { Process.Start(Page); } catch { } }

    static string Read(string path)
    {
        try { using (var c = new WebClient { Proxy = null }) return c.DownloadString(Page + path); } catch { return null; }
    }
    static void WaitThenOpen()
    {
        for (int i = 0; i < 40 && !quitting; i++) { if (Read("") != null) { Open(); return; } Thread.Sleep(250); }
    }
    static void LookForUpdate()
    {
        var m = Regex.Match(Read("api/state") ?? "", "\"updateAvailable\":\"([0-9.]+)\"");
        if (!m.Success || m.Groups[1].Value == offered) return;
        offered = m.Groups[1].Value;
        icon.ShowBalloonTip(10000, "VATSIM Remote " + offered + " is ready", "Click here to see what's new and update.", ToolTipIcon.Info);
    }

    // A Windows "job" makes sure the service can never be left running without this icon.
    static IntPtr MakeJob()
    {
        IntPtr j = CreateJobObject(IntPtr.Zero, null);
        var info = new ExtendedLimit();
        info.Basic.LimitFlags = 0x2000; // kill on close
        int size = Marshal.SizeOf(typeof(ExtendedLimit));
        IntPtr p = Marshal.AllocHGlobal(size);
        Marshal.StructureToPtr(info, p, false);
        SetInformationJobObject(j, 9, p, (uint)size);
        Marshal.FreeHGlobal(p);
        return j;
    }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimit { public long A, B; public uint LimitFlags; public UIntPtr C, D; public uint E; public UIntPtr F; public uint G, H; }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong A, B, C, D, E, F; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimit { public BasicLimit Basic; public IoCounters Io; public UIntPtr A, B, C, D; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr info, uint size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
}
