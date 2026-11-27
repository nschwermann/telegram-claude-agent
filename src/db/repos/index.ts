import type { DB } from '../index.js';
import { AgentRelayRepo } from './agentRelay.js';
import { ChatSessionsRepo } from './chatSessions.js';
import { CheckpointRepo } from './checkpoint.js';
import { DocumentsRepo } from './documents.js';
import { GroupDraftsRepo } from './groupDrafts.js';
import { MessagesRepo } from './messages.js';
import { NotesWrittenRepo } from './notesWritten.js';
import { PostsRepo } from './posts.js';
import { ReviewItemsRepo } from './reviewItems.js';

export interface Repos {
  agentRelay: AgentRelayRepo;
  checkpoint: CheckpointRepo;
  messages: MessagesRepo;
  documents: DocumentsRepo;
  posts: PostsRepo;
  notesWritten: NotesWrittenRepo;
  reviewItems: ReviewItemsRepo;
  chatSessions: ChatSessionsRepo;
  groupDrafts: GroupDraftsRepo;
}

export function makeRepos(db: DB): Repos {
  return {
    agentRelay: new AgentRelayRepo(db),
    checkpoint: new CheckpointRepo(db),
    messages: new MessagesRepo(db),
    documents: new DocumentsRepo(db),
    posts: new PostsRepo(db),
    notesWritten: new NotesWrittenRepo(db),
    reviewItems: new ReviewItemsRepo(db),
    chatSessions: new ChatSessionsRepo(db),
    groupDrafts: new GroupDraftsRepo(db),
  };
}

export {
  AgentRelayRepo,
  ChatSessionsRepo,
  CheckpointRepo,
  DocumentsRepo,
  GroupDraftsRepo,
  MessagesRepo,
  NotesWrittenRepo,
  PostsRepo,
  ReviewItemsRepo,
};
