export interface Persona {
  directory: string;
  title: string;
  role: string;
  httpPort: number;
  a2aPort: number;
  peerId: string;
  sessionId: string;
}
export interface Manifest {
  id: string;
  title: string;
  personas: Record<string, Persona>;
}
