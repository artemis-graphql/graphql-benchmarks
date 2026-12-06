package graph

// Resolver is the root resolver. Run `go tool gqlgen generate` after changing
// the schema.
type Resolver struct {
	Data *Data
}
