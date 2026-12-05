package bench;

import java.util.ArrayList;
import java.util.List;
import org.springframework.stereotype.Component;

/** The dataset from docs/SPEC.md, built once at startup. */
@Component
public class Library {
    static final int AUTHOR_COUNT = 100;
    static final int BOOK_COUNT = 1000;

    public enum Genre { FICTION, MYSTERY, SCIENCE, HISTORY, FANTASY }

    public record Book(String id, String title, int year, int pages, double rating, Genre genre, int authorId) {}

    public record Author(String id, String name, int number) {}

    public record AddBookInput(String title, int year, int pages, double rating, Genre genre, String authorId) {}

    private final List<Book> books = new ArrayList<>();
    private final List<Author> authors = new ArrayList<>();
    private final List<List<Book>> booksByAuthor = new ArrayList<>();

    public Library() {
        Genre[] genres = Genre.values();
        for (int n = 1; n <= AUTHOR_COUNT; n++) {
            authors.add(new Author(String.valueOf(n), "Author " + n, n));
            booksByAuthor.add(new ArrayList<>());
        }
        for (int n = 1; n <= BOOK_COUNT; n++) {
            Book book = new Book(
                    String.valueOf(n),
                    "Book " + n,
                    1900 + n % 125,
                    100 + (n * 7) % 900,
                    (n % 50) / 10.0,
                    genres[n % genres.length],
                    (n - 1) % AUTHOR_COUNT + 1);
            books.add(book);
            booksByAuthor.get(book.authorId() - 1).add(book);
        }
    }

    public Book bookById(String id) {
        try {
            int n = Integer.parseInt(id);
            return n >= 1 && n <= BOOK_COUNT ? books.get(n - 1) : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    public List<Book> books(int first) {
        return books.subList(0, Math.min(Math.max(first, 0), books.size()));
    }

    public List<Author> authors(int first) {
        return authors.subList(0, Math.min(Math.max(first, 0), authors.size()));
    }

    public Author author(int number) {
        return authors.get(number - 1);
    }

    public List<Book> booksOf(Author author) {
        return booksByAuthor.get(author.number() - 1);
    }
}
