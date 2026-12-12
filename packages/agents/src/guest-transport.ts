import { spawn, type ChildProcess } from "node:child_process";
import { Connection } from "@earendil-works/pi-env";

export function guestConnection(
  directory: string,
  probe?: { signal: AbortSignal; started: (guest: ChildProcess) => void },
) {
  let started = false;
  return new Connection({
    async transport(token, events) {
      if (started) throw Error("Cannot replace a lost guest");
      started = true;
      const child = spawn(
        "setpriv",
        [
          "--pdeathsig",
          "KILL",
          "qemu-system-x86_64",
          "-accel",
          "kvm",
          "-cpu",
          "host",
          "-smp",
          "2",
          "-m",
          "896",
          "-nodefaults",
          "-display",
          "none",
          "-no-reboot",
          "-nic",
          "none",
          "-kernel",
          "kernel",
          "-initrd",
          "boot.cpio",
          "-append",
          `console=ttyS0 panic=1 quiet -- ${token}`,
          ...(probe ? ["-serial", "file:console.log"] : []),
          "-device",
          "virtio-serial-pci",
          "-chardev",
          "stdio,id=pi,signal=off",
          "-device",
          "virtserialport,chardev=pi,name=pi",
          "-drive",
          "file=workspace.raw,format=raw,if=virtio",
          "-drive",
          "file=base.raw,format=raw,if=virtio,readonly=on",
        ],
        {
          cwd: directory,
          env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
          stdio: ["pipe", "pipe", probe ? "inherit" : "ignore"],
          ...(probe
            ? {
                signal: probe.signal,
                timeout: 60000,
                killSignal: "SIGKILL" as const,
              }
            : {}),
        },
      );
      child.once("error", () => events.end("Guest launch failed"));
      child.stdin.on("error", () => events.end("Guest disconnected"));
      child.stdout.on("data", events.data);
      child.stdout.once("end", () => events.end("Guest stopped"));
      probe?.started(child);
      return {
        write: (data) => child.stdin.write(data),
        close: () => child.kill("SIGKILL"),
      };
    },
  });
}
