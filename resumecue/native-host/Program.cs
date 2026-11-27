using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;

namespace ResumeCue.NativeHost
{
    class Program
    {
        private const string DefaultPipeName = "resumecue-native-messaging";

        static void Main(string[] args)
        {
            Stream stdin = Console.OpenStandardInput();
            Stream stdout = Console.OpenStandardOutput();

            string pipeName = DefaultPipeName;

            // Correctly parse Chrome command-line arguments vs custom test arguments:
            // Chrome invokes: resumecue-host.exe chrome-extension://<extension_id>/ [--parent-window=...]
            // The extension URI and parent-window flags must NOT be treated as named pipe names.
            if (args != null)
            {
                foreach (string rawArg in args)
                {
                    if (string.IsNullOrEmpty(rawArg)) continue;
                    string arg = rawArg.Trim();

                    if (arg.StartsWith("--pipe=", StringComparison.OrdinalIgnoreCase))
                    {
                        pipeName = arg.Substring("--pipe=".Length).Trim();
                    }
                    else if (!arg.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase) &&
                             !arg.StartsWith("--parent-window", StringComparison.OrdinalIgnoreCase) &&
                             !arg.Contains("://") &&
                             !arg.StartsWith("--"))
                    {
                        pipeName = arg;
                    }
                }
            }

            LogDiagnostic("Starting ResumeCue Native Host (Target Pipe: " + pipeName + ")...");
            if (args != null && args.Length > 0)
            {
                LogDiagnostic("Launched with " + args.Length + " arg(s): " + string.Join(" ", args));
            }

            NamedPipeClientStream pipeClient = null;

            try
            {
                // CRITICAL: PipeOptions.Asynchronous is mandatory for full-duplex named pipe I/O.
                // Synchronous handles on Windows serialize Read and Write in kernel, causing
                // Write to deadlock while Read is blocking.
                pipeClient = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
                LogDiagnostic("Connecting to Electron named pipe: " + pipeName);
                pipeClient.Connect(2500); // Wait up to 2.5s for Electron app pipe
                LogDiagnostic("Connected to Electron named pipe successfully.");
            }
            catch (Exception ex)
            {
                LogDiagnostic("Failed to connect to named pipe '" + pipeName + "': " + ex.Message);
                // Send safe structured error to extension and exit
                string safeMsg = "Cannot connect to Electron named pipe '" + EscapeJson(pipeName) + "'. Ensure ResumeCue desktop application is running.";
                SendToChrome(stdout, "{\"type\":\"ERROR\",\"source\":\"native-host\",\"code\":\"PIPE_CONNECTION_FAILED\",\"message\":\"" + safeMsg + "\"}");
                return;
            }

            // Pipe reading thread (Electron -> Chrome)
            Thread pipeReaderThread = new Thread(() =>
            {
                try
                {
                    byte[] lengthBuffer = new byte[4];
                    while (pipeClient.IsConnected)
                    {
                        if (!ReadExact(pipeClient, lengthBuffer, 4))
                            break;

                        int msgLen = BitConverter.ToInt32(lengthBuffer, 0);
                        if (msgLen <= 0 || msgLen > 10 * 1024 * 1024)
                            break;

                        byte[] msgBytes = new byte[msgLen];
                        if (!ReadExact(pipeClient, msgBytes, msgLen))
                            break;

                        LogDiagnostic("Pipe -> Chrome: " + msgLen + " bytes");

                        lock (stdout)
                        {
                            stdout.Write(lengthBuffer, 0, 4);
                            stdout.Write(msgBytes, 0, msgLen);
                            stdout.Flush();
                        }
                    }
                }
                catch (Exception ex)
                {
                    LogDiagnostic("Pipe reader thread terminated: " + ex.Message);
                }
                finally
                {
                    LogDiagnostic("Native host exiting because pipe connection closed.");
                    Environment.Exit(0);
                }
            });
            pipeReaderThread.IsBackground = true;
            pipeReaderThread.Start();

            // Main thread: Stdin reading loop (Chrome -> Electron)
            try
            {
                byte[] lengthBuffer = new byte[4];
                while (true)
                {
                    if (!ReadExact(stdin, lengthBuffer, 4))
                        break;

                    int msgLen = BitConverter.ToInt32(lengthBuffer, 0);
                    if (msgLen <= 0 || msgLen > 10 * 1024 * 1024)
                        break;

                    byte[] msgBytes = new byte[msgLen];
                    if (!ReadExact(stdin, msgBytes, msgLen))
                        break;

                    LogDiagnostic("Chrome -> Pipe: " + msgLen + " bytes");

                    if (pipeClient.IsConnected)
                    {
                        lock (pipeClient)
                        {
                            pipeClient.Write(lengthBuffer, 0, 4);
                            pipeClient.Write(msgBytes, 0, msgLen);
                            pipeClient.Flush();
                        }
                        LogDiagnostic("Chrome -> Pipe write completed.");
                    }
                    else
                    {
                        LogDiagnostic("Pipe client disconnected, terminating stdin loop.");
                        break;
                    }
                }
            }
            catch (Exception ex)
            {
                LogDiagnostic("Stdin reading loop terminated: " + ex.Message);
            }
            finally
            {
                LogDiagnostic("Native host stdin reader ended, closing pipeClient.");
                if (pipeClient != null)
                {
                    try { pipeClient.Close(); } catch { }
                }
            }
        }

        private static bool ReadExact(Stream stream, byte[] buffer, int count)
        {
            int offset = 0;
            while (offset < count)
            {
                int read = stream.Read(buffer, offset, count - offset);
                if (read <= 0) return false;
                offset += read;
            }
            return true;
        }

        private static void SendToChrome(Stream stdout, string json)
        {
            try
            {
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                byte[] lenBytes = BitConverter.GetBytes(bytes.Length);
                lock (stdout)
                {
                    stdout.Write(lenBytes, 0, 4);
                    stdout.Write(bytes, 0, bytes.Length);
                    stdout.Flush();
                }
            }
            catch { }
        }

        private static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", " ");
        }

        /// <summary>
        /// Diagnostic messages are strictly logged to stderr (Console.Error).
        /// Standard output (stdout) is reserved strictly for length-prefixed protocol messages.
        /// </summary>
        private static void LogDiagnostic(string message)
        {
            try
            {
                Console.Error.WriteLine("[ResumeCue Host " + DateTime.UtcNow.ToString("HH:mm:ss.fff") + "] " + message);
            }
            catch { }
        }
    }
}
