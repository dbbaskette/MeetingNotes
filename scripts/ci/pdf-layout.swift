import Foundation
import PDFKit

let file = URL(fileURLWithPath: CommandLine.arguments[1])
guard let document = PDFDocument(url: file), document.pageCount >= 2 else {
    fatalError("Expected a multipage PDF")
}
precondition(document.documentAttributes?[PDFDocumentAttribute.titleAttribute] as? String == "Summer reading festival")
let pages = (0..<document.pageCount).map { document.page(at: $0)?.string ?? "" }
let text = pages.joined(separator: "\n")
precondition(pages.prefix(2).allSatisfy { $0.contains("Checkpoint") }, "Table header did not repeat")
precondition(!text.contains("| ---") && !text.contains("Unselected task"))
precondition(text.contains("Station 54") && text.contains("Print the maps") && text.contains("Reserve the courtyard"))
print("Verified meeting title, table continuation and selected tasks on \(pages.count) pages.")
