import { readFileSync } from "node:fs";
import { ApolloServer } from "@apollo/server";
import { ApolloServerPluginLandingPageDisabled } from "@apollo/server/plugin/disabled";
import { startStandaloneServer } from "@apollo/server/standalone";
import DataLoader from "dataloader";
import { authorsByIds } from "./data.js";
import { resolvers } from "./resolvers.js";

const server = new ApolloServer({
  typeDefs: readFileSync(new URL("./schema.graphql", import.meta.url), "utf8"),
  resolvers,
  plugins: [ApolloServerPluginLandingPageDisabled()],
  introspection: true,
});

await startStandaloneServer(server, {
  listen: { port: Number(process.env.PORT ?? 8000), host: "0.0.0.0" },
  context: async () => ({ authorLoader: new DataLoader(authorsByIds) }),
});
