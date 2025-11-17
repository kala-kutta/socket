import type { ServerWebSocket } from "bun";
import prisma from "./prisma";
import secrets from "./secrets";
import {verify} from "jsonwebtoken";
import { ConnectionStatus } from "./prisma/generated/enums";
import { Prisma } from "./prisma/generated/client";

interface JwtPayload {
    username: string,
    id: string
}

let clients: ServerWebSocket<WebSocketData>[] = [];

interface WebSocketData {
    connectionId: string,
    username: string;
}

Bun.serve({
    port: secrets.websocketPortNumber,
    async fetch(req, server) {
        try {
            const connectionId = new URL(req.url).pathname.slice(1);
            const connections = await prisma.connections.findMany( { where: {
                id: connectionId
            }});

            if (connections.length != 1) {
                console.log(`ConnectionId ${connectionId} does not exist`);
                return new Response("ConnectionId not valid", { status: 400});
            }

            const matchingConnection = connections[0]!;
            if (matchingConnection.status === ConnectionStatus.stale) {
                console.log("Received stale connectionId");
                return new Response("Stale connectionId, request a new one using the Rest endpoint", { status: 400});
            }

            const authToken = req.headers.get("Authorization");

            if (!authToken) {
                console.log("Authorization token not found in header");
                return new Response("You are not logged in", { status: 401});
            }
            const jwtDecrypted = verify(authToken.replace("Bearer ", ""), secrets.jwtToken) as JwtPayload;
            const username = jwtDecrypted.username;
            const users = await prisma.user.findMany({ where: {
                username: username
            }});

            if (users.length != 1) {
                console.log("Username does not exist");
                return new Response("Could not find user matching userId", { status: 504 });
            }

            const matchingUser = users[0]!;
            if (matchingUser.connections.includes(connectionId)) {
                server.upgrade(req, {data: {connectionId: connectionId, username: matchingUser.username}});
                return;
            }

            console.log("Failed to upgrade connection, userId not authorized to access requested socket channel.");
            return new Response("Failed to upgrade connection, userId not authorized to access requested socket channel.", {
                status: 401
            });
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError) {
                console.log("Some db error occurred");
            } else {
                console.log("Failed to authenticate using authorization token");
                return new Response("Failed to authenticate using authorization token", { status: 400});
            }
        }
    },
    websocket: {
        data: {} as WebSocketData,
        async open(ws) {
            await prisma.connections.update({ where: {
                id: ws.data.connectionId
            }, data: {
                status: ConnectionStatus.opened
            }});

            if (clients.find((eachClient) => eachClient.data.username === ws.data.username)) {
                clients
                    .filter((eachClient) => eachClient.data.connectionId === ws.data.connectionId)
                    .forEach((eachClient) => {
                        eachClient.close(1000, "channel compromised, please connect again");
                    });
                    
                await prisma.connections.delete({where: {
                    id: ws.data.connectionId
                }});
                return;
            }

            clients.push(ws);

            // TODO: encrypt this
            ws.send("welcome");

            if (clients.length <= 1) {
                // TODO: encrypt this message
                ws.send("You are the only one here");
            } else {
                clients.forEach((eachClient) => {
                    if (eachClient !== ws && ws.data.connectionId === eachClient.data.connectionId) {
                        // TODO: encrypt this
                        eachClient.send(`${ws} has joined`);
                    }
                });
            }
        },
        async message(ws, message) {
            clients.forEach((eachClient) => {
                if (eachClient !== ws && ws.data.connectionId === eachClient.data.connectionId) {
                    eachClient.send(message);
                }
            });
        },
        async close(ws) {
            clients = clients.filter((eachClient) => eachClient.data.connectionId === ws.data.connectionId);

            if (clients.filter((eachClient) => eachClient.data.connectionId === ws.data.connectionId).length <= 1) {
                clients.forEach((eachClient) => {
                    if (eachClient.data.connectionId === ws.data.connectionId) {
                        // TODO: encrypt this message
                        eachClient.send("All other recipients have left, closing channel");
                        eachClient.close();
                    }
                });
                await prisma.connections.delete({where: {
                    id: ws.data.connectionId
                }});
            }
        },
    },
});