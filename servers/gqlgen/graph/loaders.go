package graph

import (
	"context"
	"net/http"
	"time"

	"github.com/artemis-graphql/graphql-benchmarks/servers/gqlgen/graph/model"
	"github.com/vikstrous/dataloadgen"
)

type loaderKey struct{}

type AuthorLoader = dataloadgen.Loader[int, *model.Author]

// LoaderMiddleware gives every request its own author loader, following the
// dataloader recipe in the gqlgen documentation.
func LoaderMiddleware(data *Data, next http.Handler) http.Handler {
	fetch := func(_ context.Context, ids []int) ([]*model.Author, []error) {
		authors := make([]*model.Author, len(ids))
		for i, id := range ids {
			authors[i] = data.Authors[id-1]
		}
		return authors, nil
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		loader := dataloadgen.NewLoader(fetch, dataloadgen.WithWait(time.Millisecond))
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), loaderKey{}, loader)))
	})
}

func authorLoader(ctx context.Context) *AuthorLoader {
	return ctx.Value(loaderKey{}).(*AuthorLoader)
}
