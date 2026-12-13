import React from "react";
import { Box, Text, render } from "ink";
function App() {
  return (
    <Box flexDirection="column">
      <Text bold color="green">RDC · CONTROL CENTER</Text>
      {Array.from({ length: 20 }, (_, i) => (
        <Text key={i}>{`22:31:${String(i).padStart(2, "0")}  read_file  succeeded  41 ms`}</Text>
      ))}
    </Box>
  );
}
const instance = render(<App />, { exitOnCtrlC: true, patchConsole: false });
setTimeout(() => { instance.unmount(); process.exit(0); }, 4000);
