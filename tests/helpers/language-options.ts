/** Narrow a fixture to the controllers under test. */
export const disabledLanguageFeatures = {
    completion: false,
    signature: false,
    hover: false,
    navigation: false,
    colors: false,
    codeActions: false,
    rename: false,
    diagnostics: false,
    serverCommands: false,
    occurrences: false,
    links: false,
} as const;
