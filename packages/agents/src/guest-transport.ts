import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Connection } from "@earendil-works/pi-env";

export function guestConnection(
  directory: string,
  options?: {
    signal: AbortSignal;
    started: (guest: ChildProcess) => void;
    timeout: number;
    diagnostics?: boolean;
    leaseFd?: number | undefined;
    contextDisk?: boolean;
  },
) {
  let started = false;
  return new Connection({
    async transport(token, events) {
      if (started) throw Error("Cannot replace a lost guest");
      started = true;
      const initramfs = await stat(join(directory, "boot.cpio"));
      const child = spawn(
        "setpriv",
        [
          "--pdeathsig",
          "KILL",
          "prlimit",
          "--as=3221225472",
          "--core=0",
          "--",
          "qemu-system-x86_64",
          ...(options?.leaseFd !== undefined ? ["-add-fd", "fd=3,set=1"] : []),
          "-accel",
          "kvm",
          "-cpu",
          "host",
          "-smp",
          "2",
          "-m",
          initramfs.size > 160 * 1024 ** 2 ? "1344" : "896",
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
          ...(options?.contextDisk
            ? ["-drive", "file=context.raw,format=raw,if=virtio,readonly=on"]
            : []),
        ],
        {
          cwd: directory,
          env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
          stdio: [
            "pipe",
            "pipe",
            options?.diagnostics ? "inherit" : "ignore",
            options?.leaseFd ?? "ignore",
          ],
          ...(options
            ? {
                signal: options.signal,
                timeout: options.timeout,
                killSignal: "SIGKILL" as const,
              }
            : {}),
        },
      );
      child.once("error", () => events.end("Guest launch failed"));
      child.stdin!.on("error", () => events.end("Guest disconnected"));
      child.stdout!.on("data", events.data);
      child.stdout!.once("end", () => events.end("Guest stopped"));
      options?.started(child);
      return {
        write: (data) => child.stdin!.write(data),
        close: () => child.kill("SIGKILL"),
      };
    },
  });
}
