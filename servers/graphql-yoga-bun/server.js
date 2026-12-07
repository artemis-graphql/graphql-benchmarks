import DataLoader from "dataloader";
import { createSchema, createYoga } from "graphql-yoga";
import { authorsByIds } from "./data.js";
import { resolvers } from "./resolvers.js";

const yoga = createYoga({
  schema: createSchema({
    typeDefs: await Bun.file(new URL("./schema.graphql", import.meta.url)).text(),
    resolvers,
  }),
  context: () => ({ authorLoader: new DataLoader(authorsByIds) }),
  graphiql: false,
  landingPage: false,
  logging: false,
});

// Yoga is a fetch handler, so Bun serves it without the node:http adapter.
Bun.serve({ fetch: yoga, port: Number(process.env.PORT ?? 8000), hostname: "0.0.0.0" });
