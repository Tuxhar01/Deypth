import { LLM_TASKS } from '../llm-task-config';
import type {
  AtomicClaim,
  ClaimRelationship,
  ClaimRelationshipAnalysisInput,
  ClaimRelationshipAnalysisOutput,
  ClaimRelationshipType,
  IClaimRelationshipAnalyzer,
} from '@ghostwriter/core';
import type { ILLMProvider } from '@ghostwriter/providers';

interface RelationshipItem {
  sourceIndex: number;
  targetIndex: number;
  type: ClaimRelationshipType;
  rationale: string;
}

interface RelationshipResponse {
  relationships: RelationshipItem[];
}

export class ClaimRelationshipAnalysisStage implements IClaimRelationshipAnalyzer {
  constructor(private llmProvider: ILLMProvider) {}

  async executeStage(
    input: ClaimRelationshipAnalysisInput,
  ): Promise<ClaimRelationshipAnalysisOutput> {
    if (input.claims.length <= 1) {
      return { documentId: input.documentId, relationships: [] };
    }

    const claimList = input.claims.map((c, i) => `[${i}] ${c.claimText}`).join('\n');

    const prompt = `Analyze the semantic relationships between the following extracted claims:
${claimList}

Identify any direct directional relationships between claims:
Types permitted: "SUPPORTS", "CONTRADICTS", "QUALIFIES", "REFINES", "CHRONOLOGICALLY_SUPERSEDES".
Strict rule: A claim cannot relate to itself (sourceIndex must not equal targetIndex).`;

    const schemaDescription = `{
  "relationships": [
    {
      "sourceIndex": "number (0-based index of source claim)",
      "targetIndex": "number (0-based index of target claim)",
      "type": "SUPPORTS" | "CONTRADICTS" | "QUALIFIES" | "REFINES" | "CHRONOLOGICALLY_SUPERSEDES",
      "rationale": "string (brief explanation of the relationship)"
    }
  ]
}`;

    let parsed: RelationshipResponse;
    try {
      parsed = await this.llmProvider.generateStructured<RelationshipResponse>(
        prompt,
        schemaDescription,
        { temperature: 0, ...LLM_TASKS.claimRelationships },
      );
    } catch {
      return { documentId: input.documentId, relationships: [] };
    }

    const validRelationships: ClaimRelationship[] = [];
    for (const rel of parsed.relationships ?? []) {
      if (
        typeof rel.sourceIndex === 'number' &&
        typeof rel.targetIndex === 'number' &&
        rel.sourceIndex !== rel.targetIndex &&
        rel.sourceIndex >= 0 &&
        rel.sourceIndex < input.claims.length &&
        rel.targetIndex >= 0 &&
        rel.targetIndex < input.claims.length
      ) {
        const sourceClaim = input.claims[rel.sourceIndex]!;
        const targetClaim = input.claims[rel.targetIndex]!;

        validRelationships.push({
          id: crypto.randomUUID(),
          sourceClaimId: sourceClaim.id,
          targetClaimId: targetClaim.id,
          type: rel.type,
          rationale: rel.rationale || 'Inferred relationship',
          origin: 'MODEL_GENERATED',
        });
      }
    }

    return {
      documentId: input.documentId,
      relationships: validRelationships,
    };
  }

  async analyzeRelationships(claims: AtomicClaim[]): Promise<ClaimRelationship[]> {
    const res = await this.executeStage({
      documentId: crypto.randomUUID(),
      claims,
    });
    return res.relationships;
  }
}
