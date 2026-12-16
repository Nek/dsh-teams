export type Result = {
  response: string;
  stopReason: string;
};
export type Block = {
  type: 'text';
  text: string;
} | {
  type: 'image';
  mimeType: string;
  data: string;
};
export type QueueItem = {
  id: string;
  source?: {
    rpcId?: string;
  };
};
export interface Agent {
  ctx: {
    plugin: (module: unknown, config: unknown) => Promise<{
      dispose: () => Promise<unknown>;
    }>;
  };
  status: string;
  inbox: {
    nextTurn: QueueItem[];
    nextStep: QueueItem[];
  };
  session: object;
  whenIdle?: () => Promise<void>;
}
export type Claim = {
  agent: Agent;
  message: {
    source?: {
      rpcId?: string;
    };
  };
  turn: number;
};
export type Event = {
  type: string;
  data: {
    turn?: number;
    message?: {
      content: {
        type: string;
        text?: string;
      }[];
    };
    reason?: {
      kind: string;
    };
  };
};
export type ModelCatalog = {
  default: {
    provider: string;
    model: string;
  };
  groups: {
    id: string;
    models: {
      id: string;
      name: string;
    }[];
  }[];
};
export interface Context {
  get(name: 'sessionQuery'): {
    readTitleSnapshot(id: string): Promise<{session: {cwd: string}}>;
  };
  get(name: 'modelController'): {catalog(): Promise<ModelCatalog>};
  agents: {
    get: (id: string) => Agent | undefined;
  };
  on(name: 'agent/inbox/claimed', fn: (claim: Claim) => void): () => void;
  on(name: 'session/event', fn: (session: object, event: Event) => void): () => void;
  sessionController: {
    create: (p: {
      cwd: string;
    }) => Promise<{
      sessionId: string;
    }>;
    rename: (p: {
      sessionId: string;
      title: string;
    }) => Promise<unknown>;
    inspect?: (id: string) => Promise<{
      meta: {
        cwd: string;
      };
    }>;
    resolveAgent: (id: string) => Promise<{
      agent?: Agent;
      error?: Error;
    }>;
    prompt: (p: {
      sessionId: string;
      requestId: string;
      mode: 'queue';
      content: unknown[];
    }, signal: AbortSignal) => Promise<{
      accepted: boolean;
    }>;
    cancel: (p: {
      sessionId: string;
    }) => unknown;
    updateQueue: (p: {
      sessionId: string;
      itemId: string;
      action: {
        kind: 'remove';
      };
    }) => Promise<unknown>;
    modelCatalog?: () => Promise<ModelCatalog>;
    projections: (p: {
      sessionId: string;
    }, signal: AbortSignal) => Promise<{
      values?: {
        modelSelection?: {
          next?: {
            provider: string;
            model: string;
          } | null;
        };
      };
    } | null>;
    selectModel: (p: {
      sessionId: string;
      provider: string;
      model: string;
    }) => Promise<unknown>;
  };
}
export type Server = {
  name: string;
  command: string;
  args: string[];
  env: {
    name: string;
    value: string;
  }[];
  type?: string;
};
export type Mount = (agent: Agent, server: Server, cwd: string) => Promise<{
  dispose: () => Promise<unknown>;
}>;
export type Identity = {
  sessionId: string;
  clientId: string;
};
export type Attachment = Identity & {
  cwd: string;
  mcpServers: Server[];
};
export type Prompt = Identity & {
  requestId: string;
  prompt: Block[];
};
export type Cancel = Identity & {
  requestId: string;
};
export type Record = {
  agent: Agent;
  clientId: string;
  mounts: Awaited<ReturnType<Mount>>[];
  spec: string;
  pending: number;
  currentRequest?: string;
};
export type Task = {
  identity: string;
  promise: Promise<Result>;
  done: boolean;
  sessionId: string;
  started?: boolean;
  cancelled?: boolean;
  finishCancel?: () => void;
};
