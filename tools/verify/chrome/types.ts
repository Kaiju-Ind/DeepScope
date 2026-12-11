/** Fields consumed from a generated extension manifest. Missing fields remain observable. */
export type Manifest = {
 manifest_version?: number;
 minimum_chrome_version?: string;
 host_permissions?: string[];
 action?: { default_popup?: string };
 side_panel?: { default_path?: string };
 options_ui?: { page?: string };
 options_page?: string;
};

/** One named verification result, retained through cleanup and printed in the final report. */
export type Assertion = { name: string; pass: boolean; evidence: Record<string, unknown> };

/** Values returned by the artifact page's explicit evaluation probe. */
export type Root = { href?: string; hasDocument?: boolean; hasGetElementById?: boolean; hasRoot?: boolean };
