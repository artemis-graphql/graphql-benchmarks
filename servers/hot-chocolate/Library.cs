namespace Bench;

/// <summary>The dataset from docs/SPEC.md, built once at startup.</summary>
public sealed class Library
{
    public const int AuthorCount = 100;
    public const int BookCount = 1000;

    private readonly Book[] _books;
    private readonly Author[] _authors;
    private readonly List<Book>[] _booksByAuthor;

    public Library()
    {
        var genres = Enum.GetValues<Genre>();
        _authors = Enumerable.Range(1, AuthorCount)
            .Select(n => new Author { Id = n.ToString(), Name = $"Author {n}", Number = n })
            .ToArray();
        _books = Enumerable.Range(1, BookCount)
            .Select(n => new Book
            {
                Id = n.ToString(),
                Title = $"Book {n}",
                Year = 1900 + n % 125,
                Pages = 100 + n * 7 % 900,
                Rating = n % 50 / 10.0,
                Genre = genres[n % genres.Length],
                AuthorId = (n - 1) % AuthorCount + 1,
            })
            .ToArray();
        _booksByAuthor = _authors.Select(_ => new List<Book>()).ToArray();
        foreach (var book in _books)
        {
            _booksByAuthor[book.AuthorId - 1].Add(book);
        }
    }

    public Book? BookById(string id)
        => int.TryParse(id, out var n) && n >= 1 && n <= BookCount ? _books[n - 1] : null;

    public ArraySegment<Book> Books(int first) => new(_books, 0, Math.Clamp(first, 0, _books.Length));

    public ArraySegment<Author> Authors(int first) => new(_authors, 0, Math.Clamp(first, 0, _authors.Length));

    public Author Author(int number) => _authors[number - 1];

    public IReadOnlyList<Book> BooksOf(Author author) => _booksByAuthor[author.Number - 1];
}
