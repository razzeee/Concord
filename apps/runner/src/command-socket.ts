import { lstat } from "node:fs/promises";

type SocketInfo = {
  uid: number;
  gid: number;
  mode: number;
  dev: number;
  ino: number;
  ctimeMs: number;
  isSocket(): boolean;
};
export function createRuntimeSocketCheck(options: {
  socket: string;
  uid: number;
  gid: number;
  inspect?: (path: string) => Promise<SocketInfo>;
  identity(): Promise<unknown>;
  verifyJournal(): Promise<void>;
  invalidate(): void;
}) {
  let accepted = "";
  const inspect = options.inspect ?? lstat;
  const fingerprint = (socket: SocketInfo) =>
    `${socket.dev}:${socket.ino}:${socket.ctimeMs}`;
  const trusted = (socket: SocketInfo) =>
    socket.isSocket() &&
    socket.uid === options.uid &&
    socket.gid === options.gid &&
    !(socket.mode & 0o007);
  return async () => {
    try {
      const socket = await inspect(options.socket);
      if (!trusted(socket)) throw Error("command_socket_untrusted");
      const current = fingerprint(socket);
      if (accepted && accepted !== current) options.invalidate();
      await options.identity();
      await options.verifyJournal();
      const after = await inspect(options.socket);
      if (!trusted(after) || fingerprint(after) !== current)
        throw Error("command_socket_changed_during_verification");
      accepted = current;
    } catch (error) {
      options.invalidate();
      throw error;
    }
  };
}
