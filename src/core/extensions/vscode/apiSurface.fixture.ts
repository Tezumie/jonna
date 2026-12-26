// The names of VS Code's stable API (vscode.d.ts 1.150, @types/vscode, MIT): each namespace's
// members ("name()" a function, "name!" an event, a bare name a value), the classes and the enums
// with their members. apiSurface.test.ts checks the shim has every one of them. Generated; when
// VS Code adds members, add them here and to the shim together.

export const NAMESPACES: Readonly<Record<string, string>> = {
  tasks:
    "registerTaskProvider() fetchTasks() executeTask() taskExecutions onDidStartTask! onDidEndTask! onDidStartTaskProcess! onDidEndTaskProcess!",
  env: "appName appRoot appHost uriScheme language clipboard machineId sessionId isNewAppInstall isAppPortable isTelemetryEnabled onDidChangeTelemetryEnabled! onDidChangeShell! createTelemetryLogger() remoteName shell uiKind openExternal() asExternalUri() logLevel onDidChangeLogLevel!",
  commands: "registerCommand() registerTextEditorCommand() executeCommand() getCommands()",
  window:
    "tabGroups activeTextEditor visibleTextEditors onDidChangeActiveTextEditor! onDidChangeVisibleTextEditors! onDidChangeTextEditorSelection! onDidChangeTextEditorVisibleRanges! onDidChangeTextEditorOptions! onDidChangeTextEditorViewColumn! visibleNotebookEditors onDidChangeVisibleNotebookEditors! activeNotebookEditor onDidChangeActiveNotebookEditor! onDidChangeNotebookEditorSelection! onDidChangeNotebookEditorVisibleRanges! terminals activeTerminal onDidChangeActiveTerminal! onDidOpenTerminal! onDidCloseTerminal! onDidChangeTerminalState! onDidChangeTerminalShellIntegration! onDidStartTerminalShellExecution! onDidEndTerminalShellExecution! state onDidChangeWindowState! showTextDocument() showNotebookDocument() createTextEditorDecorationType() showInformationMessage() showWarningMessage() showErrorMessage() showQuickPick() showWorkspaceFolderPick() showOpenDialog() showSaveDialog() showInputBox() createQuickPick() createInputBox() createOutputChannel() createWebviewPanel() setStatusBarMessage() withScmProgress() withProgress() createStatusBarItem() createTerminal() registerTreeDataProvider() createTreeView() registerUriHandler() registerWebviewPanelSerializer() registerWebviewViewProvider() registerCustomEditorProvider() registerTerminalLinkProvider() registerTerminalProfileProvider() registerFileDecorationProvider() activeColorTheme onDidChangeActiveColorTheme!",
  workspace:
    "fs rootPath workspaceFolders name workspaceFile isAgentManaged onDidChangeWorkspaceFolders! getWorkspaceFolder() asRelativePath() updateWorkspaceFolders() createFileSystemWatcher() findFiles() save() saveAs() saveAll() applyEdit() textDocuments openTextDocument() registerTextDocumentContentProvider() onDidOpenTextDocument! onDidCloseTextDocument! onDidChangeTextDocument! onWillSaveTextDocument! onDidSaveTextDocument! notebookDocuments openNotebookDocument() onDidChangeNotebookDocument! onWillSaveNotebookDocument! onDidSaveNotebookDocument! registerNotebookSerializer() onDidOpenNotebookDocument! onDidCloseNotebookDocument! onWillCreateFiles! onDidCreateFiles! onWillDeleteFiles! onDidDeleteFiles! onWillRenameFiles! onDidRenameFiles! getConfiguration() onDidChangeConfiguration! registerTaskProvider() registerFileSystemProvider() registerTimelineProvider() registerWorkspaceTimelineProvider() isTrusted onDidGrantWorkspaceTrust! decode() encode()",
  languages:
    "getLanguages() setTextDocumentLanguage() match() onDidChangeDiagnostics! getDiagnostics() createDiagnosticCollection() createLanguageStatusItem() registerCompletionItemProvider() registerInlineCompletionItemProvider() registerCodeActionsProvider() registerCodeLensProvider() registerDefinitionProvider() registerImplementationProvider() registerTypeDefinitionProvider() registerDeclarationProvider() registerHoverProvider() registerEvaluatableExpressionProvider() registerInlineValuesProvider() registerDocumentHighlightProvider() registerDocumentSymbolProvider() registerWorkspaceSymbolProvider() registerReferenceProvider() registerRenameProvider() registerDocumentSemanticTokensProvider() registerDocumentRangeSemanticTokensProvider() registerDocumentFormattingEditProvider() registerDocumentRangeFormattingEditProvider() registerOnTypeFormattingEditProvider() registerSignatureHelpProvider() registerDocumentLinkProvider() registerColorProvider() registerInlayHintsProvider() registerFoldingRangeProvider() registerSelectionRangeProvider() registerCallHierarchyProvider() registerTypeHierarchyProvider() registerLinkedEditingRangeProvider() registerDocumentDropEditProvider() registerDocumentPasteEditProvider() setLanguageConfiguration()",
  notebooks:
    "createNotebookController() registerNotebookCellStatusBarItemProvider() createRendererMessaging()",
  scm: "inputBox createSourceControl()",
  debug:
    "activeDebugSession activeDebugConsole breakpoints onDidChangeActiveDebugSession! onDidStartDebugSession! onDidReceiveDebugSessionCustomEvent! onDidTerminateDebugSession! onDidChangeBreakpoints! activeStackItem onDidChangeActiveStackItem! registerDebugConfigurationProvider() registerDebugAdapterDescriptorFactory() registerDebugAdapterTrackerFactory() startDebugging() stopDebugging() addBreakpoints() removeBreakpoints() asDebugSourceUri()",
  extensions: "getExtension() all onDidChange!",
  authentication:
    "getSession() getAccounts() onDidChangeSessions! registerAuthenticationProvider()",
  l10n: "t() bundle uri",
  tests: "createTestController()",
  chat: "createChatParticipant()",
  lm: "onDidChangeChatModels! selectChatModels() registerTool() tools invokeTool() registerMcpServerDefinitionProvider() registerLanguageModelChatProvider()",
};

export const CLASSES =
  "Position Range Selection ThemeColor ThemeIcon Uri CancellationTokenSource CancellationError Disposable EventEmitter RelativePattern CodeActionKind CodeAction CodeLens MarkdownString Hover EvaluatableExpression InlineValueText InlineValueVariableLookup InlineValueEvaluatableExpression DocumentHighlight SymbolInformation DocumentSymbol TextEdit SnippetTextEdit NotebookEdit WorkspaceEdit SnippetString SemanticTokensLegend SemanticTokensBuilder SemanticTokens SemanticTokensEdits SemanticTokensEdit ParameterInformation SignatureInformation SignatureHelp CompletionItem CompletionList InlineCompletionList InlineCompletionItem DocumentLink Color ColorInformation ColorPresentation InlayHintLabelPart InlayHint FoldingRange SelectionRange CallHierarchyItem CallHierarchyIncomingCall CallHierarchyOutgoingCall TypeHierarchyItem LinkedEditingRanges DocumentDropOrPasteEditKind DocumentDropEdit DocumentPasteEdit Location DiagnosticRelatedInformation Diagnostic TerminalLink TerminalProfile FileDecoration TaskGroup ProcessExecution ShellExecution CustomExecution Task FileSystemError DataTransferItem DataTransfer TreeItem QuickInputButtons TimelineItem NotebookRange NotebookCellOutputItem NotebookCellOutput NotebookCellData NotebookData NotebookCellStatusBarItem DebugAdapterExecutable DebugAdapterServer DebugAdapterNamedPipeServer DebugAdapterInlineImplementation Breakpoint SourceBreakpoint FunctionBreakpoint DebugThread DebugStackFrame TestTag TestRunRequest TestMessageStackFrame TestMessage TestCoverageCount FileCoverage StatementCoverage BranchCoverage DeclarationCoverage TabInputText TabInputTextDiff TabInputCustom TabInputWebview TabInputNotebook TabInputNotebookDiff TabInputTerminal TelemetryTrustedValue ChatRequestTurn ChatResponseTurn ChatResponseMarkdownPart ChatResponseFileTreePart ChatResponseAnchorPart ChatResponseProgressPart ChatResponseReferencePart ChatResponseCommandButtonPart LanguageModelChatMessage LanguageModelError McpStdioServerDefinition McpHttpServerDefinition LanguageModelToolCallPart LanguageModelToolResultPart LanguageModelTextPart LanguageModelPromptTsxPart LanguageModelToolResult LanguageModelDataPart";

export const ENUMS: Readonly<Record<string, string>> = {
  TextEditorSelectionChangeKind: "Keyboard=1 Mouse=2 Command=3",
  TextEditorCursorStyle: "Line=1 Block=2 Underline=3 LineThin=4 BlockOutline=5 UnderlineThin=6",
  TextEditorLineNumbersStyle: "Off=0 On=1 Relative=2 Interval=3",
  TextEditorRevealType: "Default=0 InCenter=1 InCenterIfOutsideViewport=2 AtTop=3",
  OverviewRulerLane: "Left=1 Center=2 Right=4 Full=7",
  DecorationRangeBehavior: "OpenOpen=0 ClosedClosed=1 OpenClosed=2 ClosedOpen=3",
  EndOfLine: "LF=1 CRLF=2",
  QuickPickItemKind: "Separator=-1 Default=0",
  InputBoxValidationSeverity: "Info=1 Warning=2 Error=3",
  CodeActionTriggerKind: "Invoke=1 Automatic=2",
  DocumentHighlightKind: "Text=0 Read=1 Write=2",
  SymbolKind:
    "File=0 Module=1 Namespace=2 Package=3 Class=4 Method=5 Property=6 Field=7 Constructor=8 Enum=9 Interface=10 Function=11 Variable=12 Constant=13 String=14 Number=15 Boolean=16 Array=17 Object=18 Key=19 Null=20 EnumMember=21 Struct=22 Event=23 Operator=24 TypeParameter=25",
  SymbolTag: "Deprecated=1",
  SignatureHelpTriggerKind: "Invoke=1 TriggerCharacter=2 ContentChange=3",
  CompletionItemKind:
    "Text=0 Method=1 Function=2 Constructor=3 Field=4 Variable=5 Class=6 Interface=7 Module=8 Property=9 Unit=10 Value=11 Enum=12 Keyword=13 Snippet=14 Color=15 File=16 Reference=17 Folder=18 EnumMember=19 Constant=20 Struct=21 Event=22 Operator=23 TypeParameter=24 User=25 Issue=26",
  CompletionItemTag: "Deprecated=1",
  CompletionTriggerKind: "Invoke=0 TriggerCharacter=1 TriggerForIncompleteCompletions=2",
  InlineCompletionTriggerKind: "Invoke=0 Automatic=1",
  InlayHintKind: "Type=1 Parameter=2",
  FoldingRangeKind: "Comment=1 Imports=2 Region=3",
  DocumentPasteTriggerKind: "Automatic=0 PasteAs=1",
  IndentAction: "None=0 Indent=1 IndentOutdent=2 Outdent=3",
  SyntaxTokenType: "Other=0 Comment=1 String=2 RegEx=3",
  ConfigurationTarget: "Global=1 Workspace=2 WorkspaceFolder=3",
  DiagnosticSeverity: "Error=0 Warning=1 Information=2 Hint=3",
  DiagnosticTag: "Unnecessary=1 Deprecated=2",
  LanguageStatusSeverity: "Information=0 Warning=1 Error=2",
  ViewColumn: "Active=-1 Beside=-2 One=1 Two=2 Three=3 Four=4 Five=5 Six=6 Seven=7 Eight=8 Nine=9",
  StatusBarAlignment: "Left=1 Right=2",
  TerminalLocation: "Panel=1 Editor=2",
  TerminalShellExecutionCommandLineConfidence: "Low=0 Medium=1 High=2",
  ExtensionKind: "UI=1 Workspace=2",
  ExtensionMode: "Production=1 Development=2 Test=3",
  ColorThemeKind: "Light=1 Dark=2 HighContrast=3 HighContrastLight=4",
  TaskRevealKind: "Always=1 Silent=2 Never=3",
  TaskPanelKind: "Shared=1 Dedicated=2 New=3",
  ShellQuoting: "Escape=1 Strong=2 Weak=3",
  TaskScope: "Global=1 Workspace=2",
  FileType: "Unknown=0 File=1 Directory=2 SymbolicLink=64",
  FilePermission: "Readonly=1",
  FileChangeType: "Changed=1 Created=2 Deleted=3",
  UIKind: "Desktop=1 Web=2",
  LogLevel: "Off=0 Trace=1 Debug=2 Info=3 Warning=4 Error=5",
  TreeItemCollapsibleState: "None=0 Collapsed=1 Expanded=2",
  TreeItemCheckboxState: "Unchecked=0 Checked=1",
  TerminalExitReason: "Unknown=0 Shutdown=1 Process=2 User=3 Extension=4",
  EnvironmentVariableMutatorType: "Replace=1 Append=2 Prepend=3",
  ProgressLocation: "SourceControl=1 Window=10 Notification=15",
  QuickInputButtonLocation: "Title=1 Inline=2 Input=3",
  TextDocumentChangeReason: "Undo=1 Redo=2",
  TextDocumentSaveReason: "Manual=1 AfterDelay=2 FocusOut=3",
  TimelineTriggerKind: "Invoke=1 Automatic=2",
  NotebookEditorRevealType: "Default=0 InCenter=1 InCenterIfOutsideViewport=2 AtTop=3",
  NotebookCellKind: "Markup=1 Code=2",
  NotebookControllerAffinity: "Default=1 Preferred=2",
  NotebookCellStatusBarAlignment: "Left=1 Right=2",
  DebugConsoleMode: "Separate=0 MergeWithParent=1",
  DebugConfigurationProviderTriggerKind: "Initial=1 Dynamic=2",
  CommentThreadCollapsibleState: "Collapsed=0 Expanded=1",
  CommentMode: "Editing=0 Preview=1",
  CommentThreadState: "Unresolved=0 Resolved=1",
  TestRunProfileKind: "Run=1 Debug=2 Coverage=3",
  ChatResultFeedbackKind: "Unhelpful=0 Helpful=1",
  LanguageModelChatMessageRole: "User=1 Assistant=2",
  LanguageModelChatToolMode: "Auto=1 Required=2",
};
