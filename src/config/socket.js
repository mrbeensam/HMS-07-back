import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { env } from "./env.js";
import { logger } from "./logger.js";

let io = null;

/**
 * Realtime channel.
 *
 * Rooms are the access control: a socket joins `hospital:<id>`, `user:<id>` and
 * one room per role it holds. Nothing is ever broadcast globally, because a
 * critical-value alert naming a patient must reach exactly the ward that has
 * them and nobody else.
 */
export function initSocket(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: env.CORS_ORIGIN ? env.CORS_ORIGIN.split(",").map((o) => o.trim()) : true,
      credentials: true,
    },
  });

  io.use((socket, next) => {
    // Token travels in the handshake auth payload, never the query string —
    // query strings land in access logs and proxy logs.
    const token = socket.handshake.auth?.token;
    if (!token) return next();
    try {
      const payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
      socket.data.userId = payload.sub;
      socket.data.hospitalId = payload.hos;
      socket.data.role = payload.role;
    } catch {
      // An invalid handshake connects roomless rather than being refused: the
      // client reconnects on its own after a token refresh, and a hard refusal
      // turns a routine token expiry into a dead realtime channel.
    }
    next();
  });

  io.on("connection", (socket) => {
    const { userId, hospitalId, role } = socket.data;
    if (userId) socket.join(`user:${userId}`);
    if (hospitalId) socket.join(`hospital:${hospitalId}`);
    if (hospitalId && role) socket.join(`hospital:${hospitalId}:role:${role}`);
  });

  logger.info("Socket.IO ready");
  return io;
}

export function getIo() {
  return io;
}

/** Emit to one user, wherever they are signed in. */
export function emitToUser(userId, event, payload) {
  io?.to(`user:${userId}`).emit(event, payload);
}

/** Emit to everyone in a hospital holding a given role — e.g. every nurse. */
export function emitToRole(hospitalId, role, event, payload) {
  io?.to(`hospital:${hospitalId}:role:${role}`).emit(event, payload);
}

export function emitToHospital(hospitalId, event, payload) {
  io?.to(`hospital:${hospitalId}`).emit(event, payload);
}
