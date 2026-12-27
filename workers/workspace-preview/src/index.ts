import { createWorkspacePreviewHttpServer } from './http';
import { configuredWorkspacePreviewRuntime } from './runtime';

const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid preview port.');
const server = createWorkspacePreviewHttpServer(configuredWorkspacePreviewRuntime());
server.listen(port, '0.0.0.0');
process.once('SIGTERM', () => server.close());
