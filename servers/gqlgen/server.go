package main

import (
	"log"
	"net/http"
	"os"

	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/99designs/gqlgen/graphql/handler/extension"
	"github.com/99designs/gqlgen/graphql/handler/lru"
	"github.com/99designs/gqlgen/graphql/handler/transport"
	"github.com/artemis-graphql/graphql-benchmarks/servers/gqlgen/graph"
	"github.com/vektah/gqlparser/v2/ast"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8000"
	}

	data := graph.NewData()
	srv := handler.New(graph.NewExecutableSchema(graph.Config{Resolvers: &graph.Resolver{Data: data}}))
	srv.AddTransport(transport.POST{})
	// The query cache and introspection are set up as in the `gqlgen init` template.
	srv.SetQueryCache(lru.New[*ast.QueryDocument](1000))
	srv.Use(extension.Introspection{})

	http.Handle("/graphql", graph.LoaderMiddleware(data, srv))
	log.Fatal(http.ListenAndServe(":"+port, nil))
}
