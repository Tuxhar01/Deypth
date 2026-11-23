import { createHash } from 'node:crypto';
import type {
  DocumentRecord,
  IInputIngestionStage,
  InputIngestionInput,
  InputIngestionOutput,
} from '@ghostwriter/core';

export class InputIngestionStage implements IInputIngestionStage {
  async execute(input: InputIngestionInput): Promise<InputIngestionOutput> {
    const rawContent = input.input.rawContent;
    const contentHashSha256 = createHash('sha256').update(rawContent, 'utf8').digest('hex');
    const documentId = crypto.randomUUID();

    const document: DocumentRecord = {
      id: documentId,
      inputId: input.input.id,
      mimeType: input.input.type === 'text' ? 'text/plain' : 'text/html',
      rawContent,
      contentHashSha256,
      origin: input.input.origin,
      ingestedAt: new Date().toISOString(),
    };

    return { document };
  }
}
