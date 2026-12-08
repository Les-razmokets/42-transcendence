import { Histogram } from '@prometheus-io/client';
import { Gauge } from '@prometheus-io/client';

export const httpRequestDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'] as const,
});

export const websocketConnections = new Gauge({
  name: 'websockets_connections_active',
  help: 'Number of active connections in websockets',
});
