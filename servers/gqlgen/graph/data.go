package graph

import (
	"fmt"
	"strconv"

	"github.com/artemis-graphql/graphql-benchmarks/servers/gqlgen/graph/model"
)

const (
	authorCount = 100
	bookCount   = 1000
)

// Data is the dataset from docs/SPEC.md, built once at startup.
type Data struct {
	Books   []*model.Book
	Authors []*model.Author
}

func NewData() *Data {
	data := &Data{}
	for n := 1; n <= authorCount; n++ {
		data.Authors = append(data.Authors, &model.Author{ID: strconv.Itoa(n), Name: fmt.Sprintf("Author %d", n)})
	}
	for n := 1; n <= bookCount; n++ {
		book := &model.Book{
			ID:       strconv.Itoa(n),
			Title:    fmt.Sprintf("Book %d", n),
			Year:     1900 + n%125,
			Pages:    100 + (n*7)%900,
			Rating:   float64(n%50) / 10,
			Genre:    model.AllGenre[n%len(model.AllGenre)],
			AuthorID: (n-1)%authorCount + 1,
		}
		data.Books = append(data.Books, book)
		author := data.Authors[book.AuthorID-1]
		author.Books = append(author.Books, book)
	}
	return data
}
