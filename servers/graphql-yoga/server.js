import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import DataLoader from "dataloader";
import { createSchema, createYoga } from "graphql-yoga";
import { authorsByIds } from "./data.js";
import { resolvers } from "./resolvers.js";

const yoga = createYoga({
  schema: createSchema({
    typeDefs: readFileSync(new URL("./schema.graphql", import.meta.url), "utf8"),
    resolvers,
  }),
  context: () => ({ authorLoader: new DataLoader(authorsByIds) }),
  graphiql: false,
  landingPage: false,
  logging: false,
});

createServer(yoga).listen(Number(process.env.PORT ?? 8000), "0.0.0.0");
