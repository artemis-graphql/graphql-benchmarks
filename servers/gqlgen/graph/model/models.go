package model

// Book has no Author field, so gqlgen generates a resolver for Book.author.
type Book struct {
	ID       string
	Title    string
	Year     int
	Pages    int
	Rating   float64
	Genre    Genre
	AuthorID int
}

type Author struct {
	ID    string
	Name  string
	Books []*Book
}
