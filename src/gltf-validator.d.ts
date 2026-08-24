declare module "gltf-validator" {
  export type ValidationMessage = {
    code: string;
    message: string;
    severity: number;
    pointer?: string;
  };

  export type ValidationReport = {
    issues: {
      numErrors: number;
      numWarnings: number;
      numInfos: number;
      numHints: number;
      messages: ValidationMessage[];
    };
    [key: string]: unknown;
  };

  export function validateBytes(
    data: Uint8Array,
    options?: { uri?: string; format?: "glb" | "gltf"; writeTimestamp?: boolean; maxIssues?: number },
  ): Promise<ValidationReport>;
}
