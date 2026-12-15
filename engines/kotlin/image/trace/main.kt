// Sample program for kotlinc-image.sh's tracing run: it touches the language features learners use, so the trace
// records the compiler paths they need. It is compiled, not run.

sealed interface Shape {
    data class Circle(val r: Double) : Shape
    data class Rect(val w: Int, val h: Int) : Shape
    object Empty : Shape
}

enum class Level { LOW, MID, HIGH }

interface Named { val name: String }

class Account(override val name: String, private var cents: Long = 0) : Named, Comparable<Account> {
    fun deposit(amount: Long): Account { require(amount > 0) { "amount must be positive" }; cents += amount; return this }
    val balance get() = cents
    override fun compareTo(other: Account) = compareValuesBy(this, other, { it.cents }, { it.name })
    override fun toString() = "$name:$cents"
}

fun area(s: Shape): Double = when (s) {
    is Shape.Circle -> 3.0 * s.r * s.r
    is Shape.Rect -> (s.w * s.h).toDouble()
    Shape.Empty -> 0.0
}

fun <T : Comparable<T>> topN(xs: Iterable<T>, n: Int): List<T> = xs.sortedDescending().take(n)

fun String.words(): List<String> = trim().split(Regex("\\s+")).filter { it.isNotEmpty() }

inline fun <R> timed(block: () -> R): R = block()

class Counter<K> { private val m = mutableMapOf<K, Int>(); fun add(k: K) { m[k] = (m[k] ?: 0) + 1 }; fun top() = m.entries.maxByOrNull { it.value }?.key }

tailrec fun fibFrom(i: Int, a: Long, b: Long): Long = if (i == 0) a else fibFrom(i - 1, b, a + b)

fun fib(n: Int): Long = fibFrom(n, 0, 1)

fun main() {
    val lines = generateSequence { readlnOrNull() }.toList()
    val n = lines.firstOrNull()?.trim()?.toIntOrNull() ?: 0
    val nums = lines.drop(1).flatMap { it.words() }.mapNotNull { it.toLongOrNull() }
    val sb = StringBuilder()
    sb.append("n=").append(n).append(' ').append(nums.sum()).appendLine()
    val shapes = listOf(Shape.Circle(1.5), Shape.Rect(2, 3), Shape.Empty)
    println(shapes.joinToString(",") { area(it).toString() })
    val accounts = listOf(Account("b").deposit(5), Account("a").deposit(5), Account("c").deposit(9))
    println(topN(accounts, 2))
    val counter = Counter<Char>(); "mississippi".forEach(counter::add); println(counter.top())
    val grouped = nums.groupBy { if (it % 2 == 0L) "even" else "odd" }.mapValues { (_, v) -> v.size }
    println(grouped.toList().sortedBy { it.first })
    val level = Level.values().firstOrNull { it.ordinal == n % 3 } ?: Level.LOW
    println(level.name.lowercase())
    val set = hashSetOf(3, 1, 2); val dq = ArrayDeque<Int>(); dq.addLast(1); dq.addFirst(0)
    println("${set.sorted()} ${dq.removeLast()} ${fib(40)} ${timed { 6 * 7 }}")
    val arr = IntArray(5) { it * it }; arr.sortDescending(); println(arr.contentToString())
    val matrix = Array(3) { r -> LongArray(3) { c -> (r * 3 + c).toLong() } }
    println(matrix.sumOf { row -> row.sum() })
    try { check(n >= 0) { "negative" }; error("boom") } catch (e: IllegalStateException) { println(e.message) }
    val text = buildString { for (i in 1..3) append(i) }; println(text.reversed().padStart(5, '*'))
    println("%d".let { it.length } + "a,b,,c".split(",").count { it.isBlank() })
    val lazyValue by lazy { nums.maxOrNull() ?: -1 }; println(lazyValue)
    println(sb.toString().trimEnd())
}
