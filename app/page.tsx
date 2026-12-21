export default function Home() {
    return (
      <main style={{ maxWidth: 640, margin: "4rem auto", padding: "0 1rem", lineHeight: 1.6 }}>
        <h1>Twiggy Genie</h1>
        <p>Order food from any AI assistant, over MCP. The chat app is coming next.</p>
        <ul>
          <li><code>POST /api/eval/token</code>: get a test bearer token</li>
          <li><code>/mcp</code>: the MCP endpoint (Streamable HTTP, bearer token)</li>
          <li><code>GET /api/health</code>: status</li>
        </ul>
      </main>
    );
  }