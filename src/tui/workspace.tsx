import React, { useRef, useState } from "react";
import { Box, Text, render, useApp, useInput, useStdout } from "ink";
import { commandRegistry, type RunOptions } from "../application/commands.js";
import manifest from "../../package.json" with { type: "json" };

const { version } = manifest;

type Runner = (args: string[], options?: RunOptions) => Promise<number>;

function CommandInput({
  value,
  onChange,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}): React.ReactElement {
  useInput((input, key) => {
    if (key.return) {
      onSubmit();
    } else if (key.backspace || key.delete) {
      onChange(Array.from(value).slice(0, -1).join(""));
    } else if (
      !key.ctrl &&
      !key.meta &&
      !key.upArrow &&
      !key.downArrow &&
      !key.leftArrow &&
      !key.rightArrow &&
      !key.tab &&
      !key.escape
    ) {
      onChange(value + input);
    }
  });
  return <Text>{value || <Text dimColor>/status</Text>}</Text>;
}

function Header(): React.ReactElement {
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold>RDC {version} · Remote Commander</Text>
      <Text dimColor>Desktop Commander over Secure MCP Tunnel</Text>
      <Text dimColor>Local status is observed separately from external plugin calls.</Text>
    </Box>
  );
}

function Workspace({ run }: { run: Runner }): React.ReactElement {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [inputEpoch, setInputEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    "Type / to discover commands. Ctrl+C cancels the active operation.",
  );
  const active = useRef<AbortController | null>(null);
  const { exit } = useApp();
  const { write } = useStdout();
  const definitions = commandRegistry();
  const commandText = query.trim().replace(/^\//, "").replaceAll(/\s+/g, " ");
  const matching = definitions.filter(({ name }) => name.startsWith(commandText));
  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      if (busy) {
        active.current?.abort();
        setMessage("Cancelling the active operation; the detached service is not stopped.");
      } else exit();
      return;
    }
    if (query.startsWith("/") && matching.length > 0 && (key.upArrow || key.downArrow))
      setSelected(
        (value) => (value + (key.downArrow ? 1 : -1) + matching.length) % matching.length,
      );
    if (key.escape && busy) {
      active.current?.abort();
      setMessage("Cancelling the active operation; the detached service is not stopped.");
      return;
    }
    if (key.escape) {
      setQuery("");
      setInputEpoch((value) => value + 1);
      setSelected(0);
    }
  });
  const submit = async (value: string): Promise<void> => {
    if (!value.trim()) return;
    const typed = value.trim().replace(/^\//, "").replaceAll(/\s+/g, " ");
    if (typed === "exit") {
      exit();
      return;
    }
    const definition = definitions.find(
      ({ name }) => typed === name || typed.startsWith(`${name} `),
    );
    const command = definition ?? (query.startsWith("/") ? matching[selected] : undefined);
    if (!command) {
      setMessage(`Unknown command: /${typed}. Type /help to list commands.`);
      setQuery("");
      setInputEpoch((value) => value + 1);
      setSelected(0);
      return;
    }
    const args = definition ? typed.split(" ") : command.name.split(" ");
    setQuery("");
    setInputEpoch((value) => value + 1);
    setSelected(0);
    if (command.name === "auth login" && args.length > 2 && !args[2]?.startsWith("--")) {
      setMessage("Use /auth login to enter the key in the hidden prompt.");
      return;
    }
    setBusy(true);
    setMessage(`Running /${command.name}…`);
    const controller = new AbortController();
    active.current = controller;
    try {
      const code = await run(args, {
        signal: controller.signal,
        onOutput: write,
        ownsTerminalInput: true,
      });
      setMessage(
        controller.signal.aborted
          ? `/${command.name} cancelled. The detached service was not stopped.`
          : `/${command.name} finished with exit status ${code}.`,
      );
    } catch (error) {
      setMessage(
        controller.signal.aborted
          ? `/${command.name} cancelled. The detached service was not stopped.`
          : `/${command.name} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      active.current = null;
      setBusy(false);
    }
  };
  return (
    <Box flexDirection="column">
      <Header />
      <Box marginTop={1}>
        <Text>{message}</Text>
      </Box>
      {query.startsWith("/") && !busy ? (
        <Box flexDirection="column" marginTop={1}>
          {matching.map(({ name, description }, index) => (
            <Text key={name} {...(index === selected ? { color: "cyan" as const } : {})}>
              {index === selected ? ">" : " "} /{name.padEnd(18)} {description}
            </Text>
          ))}
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text color="cyan">&gt; </Text>
        {busy ? (
          <Text dimColor>working… Esc/Ctrl+C cancel</Text>
        ) : (
          <CommandInput
            key={inputEpoch}
            value={query}
            onChange={(value) => {
              setQuery(value);
              setSelected(0);
            }}
            onSubmit={() => {
              void submit(query);
            }}
          />
        )}
      </Box>
      <Text dimColor>
        ↑/↓ select · Enter run · Esc clears input or cancels · Ctrl+C exits or cancels
      </Text>
    </Box>
  );
}

export async function startWorkspace(run: Runner): Promise<number> {
  const instance = render(<Workspace run={run} />, { exitOnCtrlC: false });
  await instance.waitUntilExit();
  return 0;
}
