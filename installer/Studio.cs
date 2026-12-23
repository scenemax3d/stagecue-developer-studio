using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Studio : Form {
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly bool HebrewOnly = File.Exists(Path.Combine(Root,"hebrew-only.marker"));
    static readonly int Port = HebrewOnly ? 21880 : 21870;
    static readonly string Origin = "http://127.0.0.1:" + Port;
    static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),HebrewOnly ? "Stagecue-Hebrew" : "Stagecue-Multilingual","Workspace");
    readonly List<Process> children = new List<Process>();
    readonly WebView2 browser = new WebView2();
    readonly Label loading = new Label {Text="Starting Stagecue Developer Studio…",Dock=DockStyle.Fill,TextAlign=System.Drawing.ContentAlignment.MiddleCenter};
    readonly object logLock = new object();
    IntPtr job;
    bool closing;
    int startupAttempt;
    void OpenHome() {
        startupAttempt++;
        loading.Text="Opening adventure library…";
        loading.Visible=true;
        loading.BringToFront();
        browser.Source=new Uri(Origin+"/?launch="+Guid.NewGuid().ToString("N"));
    }
    async void HomeLoaded(object sender,CoreWebView2NavigationCompletedEventArgs e) {
        int attempt=startupAttempt;
        string failure=e.WebErrorStatus.ToString();
        try {
            if(e.IsSuccess) {
                // Navigation can succeed even when a script fails to load and React never mounts.
                for(int i=0;i<40&&!closing&&attempt==startupAttempt;i++) {
                    var ready=await browser.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('.scene-library .library-grid, .library-startup')");
                    if(closing||attempt!=startupAttempt)return;
                    if(ready=="true") {
                        browser.NavigationCompleted-=HomeLoaded;
                        loading.Visible=false;
                        browser.BringToFront();
                        return;
                    }
                    await Task.Delay(200);
                }
                failure="Adventure library did not render";
            }
        } catch(Exception ex) { failure=ex.Message; }
        if(closing||attempt!=startupAttempt)return;
        Log("Startup attempt "+attempt+": "+failure);
        if(attempt==1)OpenHome();
        else {
            loading.Text="Stagecue could not open the adventure library. Click here to retry.";
            loading.Cursor=Cursors.Hand;
            loading.Click-=RetryHome;
            loading.Click+=RetryHome;
        }
    }
    void RetryHome(object sender,EventArgs e) {
        loading.Click-=RetryHome;
        loading.Cursor=Cursors.Default;
        OpenHome();
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job,int cls,IntPtr info,uint length);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    void CreateJob() {
        job=CreateJobObject(IntPtr.Zero,null);
        // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION, KILL_ON_JOB_CLOSE.
        byte[] info=new byte[144];BitConverter.GetBytes(0x2000).CopyTo(info,16);
        var ptr=Marshal.AllocHGlobal(info.Length);
        try { Marshal.Copy(info,0,ptr,info.Length);
            if(job==IntPtr.Zero || !SetInformationJobObject(job,9,ptr,(uint)info.Length))throw new Exception("Cannot initialize studio services.");
        } finally {Marshal.FreeHGlobal(ptr);}
    }
    void Log(string line){if(line!=null)lock(logLock)File.AppendAllText(Path.Combine(Data,"studio.log"),line+Environment.NewLine);}
    void StartService(string exe,string args,params string[] environment){
        var si=new ProcessStartInfo(Path.Combine(Root,exe),args){WorkingDirectory=Data,UseShellExecute=false,CreateNoWindow=true,RedirectStandardError=true,RedirectStandardOutput=true};
        // Cloud speech is opt-in per Studio session, independent of the launcher.
        si.EnvironmentVariables.Remove("ELEVENLABS_API_KEY");
        si.EnvironmentVariables.Remove("STAGECUE_LIVE_TAKES_DIR");
        for(int i=0;i<environment.Length;i+=2)si.EnvironmentVariables[environment[i]]=environment[i+1];
        var p=new Process{StartInfo=si};
        p.OutputDataReceived+=(s,e)=>Log(e.Data);p.ErrorDataReceived+=(s,e)=>Log(e.Data);
        p.Start();children.Add(p);
        if(!AssignProcessToJobObject(job,p.Handle))throw new Exception("Cannot supervise "+exe);
        p.BeginErrorReadLine();p.BeginOutputReadLine();
    }
    string Quote(string path){return "\""+Path.Combine(Root,path)+"\"";}
    bool Ready(int port){return Array.Exists(IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners(), e=>e.Port==port);}
    async void Launch(object sender,EventArgs args) {
        try{
            Directory.CreateDirectory(Data);
            File.WriteAllText(Path.Combine(Data,"studio.log"),"");
            CreateJob();
            foreach(int port in new[]{Port,Port+1,Port+2})if(Ready(port))throw new Exception("Studio port "+port+" is already in use.");
            StartService("relay.exe","","SCENEMAX_MP_BIND_ADDRESS","127.0.0.1","SCENEMAX_MP_PORT",(Port+3).ToString());
            StartService("gateway.exe","127.0.0.1:"+(Port+2)+" 127.0.0.1:"+(Port+3)+" "+Origin);
            StartService(@"python\python.exe","-u "+Quote("asr.py"),"CUE_PORT",(Port+1).ToString(),"CUE_HEBREW_MODEL",Path.Combine(Root,@"models\hebrew"),"CUE_MODEL",Path.Combine(Root,@"models\whisper"),"HF_HUB_OFFLINE","1","CUE_ASR",HebrewOnly ? "streaming" : "whisper");
            StartService(@"python\python.exe","-u "+Quote("serve.py"),"STAGECUE_HTTP_PORT",Port.ToString());
            for(int i=0;;i++){
                if(closing)return;
                foreach(var p in children)if(p.HasExited)throw new Exception("A local service stopped. See "+Path.Combine(Data,"studio.log"));
                if(Ready(Port)&&Ready(Port+1)&&Ready(Port+2))break;
                if(i==300)throw new Exception("Timed out starting studio services. See "+Path.Combine(Data,"studio.log"));
                await Task.Delay(200);
            }
            var options=new CoreWebView2EnvironmentOptions();
            options.AdditionalBrowserArguments="--enable-features=PreferredAudioOutputDevices --enable-blink-features=PreferredAudioOutputDevices";
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Data,"WebView"),options);
            if(closing)return;
            await browser.EnsureCoreWebView2Async(env);
            browser.CoreWebView2.Settings.IsStatusBarEnabled=false;
            browser.CoreWebView2.Settings.IsNonClientRegionSupportEnabled=true;
            browser.CoreWebView2.WebMessageReceived+=WindowCommand;
            browser.NavigationCompleted+=HomeLoaded;
            browser.Visible=true;
            OpenHome();
        }catch(Exception e){if(!closing){MessageBox.Show(this,e.Message,"Stagecue startup");Close();}}
    }
    const int FrameWidth = 4;
    protected override CreateParams CreateParams {
        get {
            var p = base.CreateParams;
            // Keep native sizing, snapping and taskbar controls with a client-drawn frame.
            p.Style |= 0x40000 | 0x20000 | 0x10000 | 0x80000;
            return p;
        }
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x83) { m.Result = IntPtr.Zero; return; } // WM_NCCALCSIZE
        if (m.Msg == 0x84 && WindowState == FormWindowState.Normal) {
            int coords = unchecked((int)m.LParam.ToInt64());
            var pt = PointToClient(new Point((short)coords, (short)(coords >> 16)));
            bool left = pt.X < FrameWidth, right = pt.X >= ClientSize.Width - FrameWidth;
            bool top = pt.Y < FrameWidth, bottom = pt.Y >= ClientSize.Height - FrameWidth;
            int hit = top ? (left ? 13 : right ? 14 : 12) :
                      bottom ? (left ? 16 : right ? 17 : 15) : left ? 10 : right ? 11 : 0;
            if (hit != 0) { m.Result = new IntPtr(hit); return; }
        }
        base.WndProc(ref m);
    }
    static bool StudioPage(string source) {
        Uri uri;
        return Uri.TryCreate(source, UriKind.Absolute, out uri) &&
            uri.Scheme == "http" && uri.Host == "127.0.0.1" && uri.Port == Port && uri.AbsolutePath == "/";
    }
    void ReportWindowState() {
        if (!closing && browser.CoreWebView2 != null && StudioPage(browser.CoreWebView2.Source))
            browser.CoreWebView2.PostWebMessageAsString(WindowState == FormWindowState.Maximized ? "window:maximized" : "window:normal");
    }
    void WindowCommand(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
        if (!StudioPage(e.Source)) return;
        switch(e.WebMessageAsJson) {
            case "\"window:minimize\"": WindowState = FormWindowState.Minimized; break;
            case "\"window:toggle\"": WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized; break;
            case "\"window:state\"": ReportWindowState(); break;
            case "\"window:close\"": Close(); break;
        }
    }
    Studio(){ Text="Stagecue Developer Studio" + (HebrewOnly ? " (Hebrew)" : ""); FormBorderStyle=FormBorderStyle.None; Icon=System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); ShowIcon=true;
        BackColor=Color.Black; Padding=new Padding(FrameWidth); MinimumSize=new Size(580,380);
        loading.BackColor=Color.White;
        Resize+=(s,e)=>{ Padding=new Padding(WindowState==FormWindowState.Maximized ? 0 : FrameWidth); ReportWindowState(); };
        LocationChanged+=(s,e)=>{
            if (WindowState==FormWindowState.Normal) {
                var screen=Screen.FromControl(this);
                var bounds=screen.WorkingArea;
                bounds.Offset(-screen.Bounds.X,-screen.Bounds.Y);
                MaximizedBounds=bounds;
            }
        };
        Width=1280; Height=850;
        StartPosition=FormStartPosition.CenterScreen;
        Load+=(s,e)=>{ WindowState=FormWindowState.Maximized; };
        browser.Dock=DockStyle.Fill;browser.Visible=false;
        Controls.Add(browser);Controls.Add(loading);Shown+=Launch;
        FormClosing+=(s,e)=>{closing=true;foreach(var p in children){try{if(!p.HasExited)p.Kill();}catch(InvalidOperationException){}}
            if(job!=IntPtr.Zero)CloseHandle(job);};
    }
    [STAThread] static void Main(){bool first;using(var mutex=new Mutex(true,@"Local\Stagecue.RehearsalStudio"+(HebrewOnly ? ".Hebrew" : ""),out first)){
        if(!first){MessageBox.Show("Stagecue is already running.");return;}
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);Application.Run(new Studio());}}
}
