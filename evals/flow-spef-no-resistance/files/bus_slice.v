// Bus slice with a local sum: a public test design.
// A W-bit bus crosses the block from the west edge (bus_w) to the east edge (bus_e). The block adds each word that
// it sees to a local sum. With put = 1, it puts the sum on the bus in place of the word that crosses.
module bus_slice #(parameter W = 16) (
    input  wire         clk,
    input  wire         rst_n,
    input  wire         put,
    input  wire [W-1:0] bus_w,
    output wire [W-1:0] bus_e
);
    reg [W-1:0] sum;
    reg         put_q;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            sum <= 0; put_q <= 0;
        end else begin
            sum <= sum + bus_w; put_q <= put;
        end
    end
    assign bus_e = put_q ? sum : bus_w;
endmodule
